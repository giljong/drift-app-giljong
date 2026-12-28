import { describe, expect, it } from "vitest";
import type { FlowDef } from "@drift/core";
import {
  classifyFlow,
  emptyStats,
  onlyDocs,
  statKey,
  suggestNext,
} from "../electron/next-step";

const base = { createdAt: "", updatedAt: "" };
const deploy: FlowDef = {
  ...base,
  id: "d",
  name: "Drift 릴리스",
  projectDir: "/work/app",
  steps: [
    { id: "1", kind: "local", label: "Build", command: "npm run build" },
    { id: "2", kind: "approve", label: "Publish?" },
  ],
};
const test: FlowDef = {
  ...base,
  id: "t",
  name: "테스트",
  projectDir: "/work/app",
  steps: [{ id: "1", kind: "local", label: "Test", command: "npm test" }],
};
const verify: FlowDef = {
  ...base,
  id: "v",
  name: "검증",
  projectDir: "/work/app",
  steps: [{ id: "1", kind: "local", label: "Health", command: "curl -fsS https://x/health" }],
};
const other: FlowDef = {
  ...base,
  id: "o",
  name: "Other repo release",
  projectDir: "/work/other",
  steps: [],
};
const flows = [deploy, test, verify, other];
const sig = { project: "/work/app", editedFiles: ["/work/app/a.ts"], dirty: false, head: "h1" };
const NOW = 1_000_000_000_000;

describe("classifyFlow", () => {
  it("reads name and steps", () => {
    expect(classifyFlow(deploy)).toBe("deploy");
    expect(classifyFlow(test)).toBe("test");
    expect(classifyFlow(verify)).toBe("verify");
    expect(classifyFlow({ ...base, id: "x", name: "Misc", steps: [{ id: "1", kind: "ssh", label: "Run" }] })).toBe("deploy");
    expect(classifyFlow({ ...base, id: "y", name: "Misc", steps: [] })).toBe("other");
  });
});

describe("onlyDocs", () => {
  it("is true only when every file is documentation", () => {
    expect(onlyDocs(["/a/README.md", "/a/src/x.ts"])).toBe(false);
    expect(onlyDocs(["/a/README.md", "/a/docs/guide.md"])).toBe(true);
    expect(onlyDocs([])).toBe(false);
  });
});

describe("suggestNext", () => {
  it("offers the test flow while changes are uncommitted", () => {
    const r = suggestNext(flows, { ...sig, dirty: true }, emptyStats(), NOW)!;
    expect(r.stage).toBe("test");
    expect(r.picks.map((p) => p.flowId)).toEqual(["t"]);
    expect(r.picks[0]).toMatchObject({ main: true, reason: { kind: "edited", count: 1 } });
  });

  it("offers deploy first, then test, after a commit", () => {
    const r = suggestNext(flows, sig, emptyStats(), NOW)!;
    expect(r.stage).toBe("deploy");
    expect(r.picks.map((p) => [p.flowId, p.main])).toEqual([
      ["d", true],
      ["t", false],
    ]);
  });

  it("ignores flows of other projects and stays quiet without a match", () => {
    expect(suggestNext(flows, { ...sig, project: "/work/none" }, emptyStats(), NOW)).toBeNull();
  });

  it("stays quiet when nothing was edited or only docs were", () => {
    expect(suggestNext(flows, { ...sig, editedFiles: [] }, emptyStats(), NOW)).toBeNull();
    expect(suggestNext(flows, { ...sig, editedFiles: ["/work/app/README.md"] }, emptyStats(), NOW)).toBeNull();
  });

  it("does not re-offer a deploy that already shipped this commit", () => {
    const stats = emptyStats();
    stats.deployed["d"] = { head: "h1", at: NOW - 86_400_000 };
    expect(suggestNext(flows, sig, stats, NOW)).toBeNull();
    stats.deployed["d"] = { head: "old", at: NOW - 2 * 86_400_000 };
    const r = suggestNext(flows, sig, stats, NOW)!;
    expect(r.picks[0]!.reason).toEqual({ kind: "deploy", days: 2 });
  });

  it("offers verify after a deploy that has no verification step", () => {
    const r = suggestNext(flows, { ...sig, justDeployed: "d" }, emptyStats(), NOW)!;
    expect(r.stage).toBe("verify");
    expect(r.picks.map((p) => p.flowId)).toEqual(["v"]);
    const selfChecking = { ...deploy, steps: [...deploy.steps, { id: "3", kind: "local" as const, label: "검증" }] };
    expect(suggestNext([selfChecking, verify], { ...sig, justDeployed: "d" }, emptyStats(), NOW)).toBeNull();
  });

  it("mutes a flow after three dismissals in a row at that stage", () => {
    const stats = emptyStats();
    stats.flows[statKey("deploy", "d")] = { accepted: 0, dismissed: 3, streak: 3 };
    const r = suggestNext(flows, sig, stats, NOW);
    expect(r).toBeNull();
  });

  it("ranks the flow the user actually runs first", () => {
    const deploy2 = { ...deploy, id: "d2", name: "Server deploy" };
    const stats = emptyStats();
    stats.flows[statKey("deploy", "d2")] = { accepted: 3, dismissed: 0, streak: 0, lastOk: true };
    const r = suggestNext([deploy, deploy2, test], sig, stats, NOW)!;
    expect(r.picks[0]).toMatchObject({ flowId: "d2", main: true, lastOk: true });
  });
});
