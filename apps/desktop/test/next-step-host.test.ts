import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { FlowDef } from "@drift/core";
import { createNextStepHost, type NextStepsPayload } from "../electron/next-step-host";

const g = (cwd: string, ...a: string[]) =>
  execFileSync("git", ["-C", cwd, "-c", "user.email=a@b.c", "-c", "user.name=t", ...a], { stdio: "pipe" });

function setup() {
  const repo = mkdtempSync(path.join(os.tmpdir(), "next-step-"));
  g(repo, "init", "-q");
  writeFileSync(path.join(repo, "a.ts"), "1");
  g(repo, "add", ".");
  g(repo, "commit", "-qm", "init");
  const base = { createdAt: "", updatedAt: "", projectDir: repo };
  const flows: FlowDef[] = [
    { ...base, id: "d", name: "Release", steps: [{ id: "1", kind: "local", label: "Build" }] },
    { ...base, id: "t", name: "Test", steps: [{ id: "1", kind: "local", label: "t", command: "npm test" }] },
    { ...base, id: "v", name: "검증", steps: [{ id: "1", kind: "local", label: "h", command: "curl x" }] },
  ];
  const sent: NextStepsPayload[] = [];
  const host = createNextStepHost({
    dataDir: () => mkdtempSync(path.join(os.tmpdir(), "next-data-")),
    listFlows: async () => flows,
    cwdOf: () => repo,
    cardIds: () => ["c1"],
    send: (p) => sent.push(p),
  });
  /** Runs the step and waits for the suggestion it causes, however long git takes. */
  const after = async (step: () => void) => {
    const n = sent.length;
    step();
    await vi.waitFor(() => expect(sent.length).toBeGreaterThan(n), { timeout: 4000, interval: 10 });
    return sent[sent.length - 1]!;
  };
  return { repo, host, after };
}

describe("next-step host", () => {
  it("walks test -> deploy -> verify and stays quiet once handled", async () => {
    const { repo, host, after } = setup();
    const stop = () => host.onHook({ cardId: "c1", event: "Stop", status: "done" });
    const file = path.join(repo, "a.ts");
    host.onHook({ cardId: "c1", event: "PostToolUse", status: "running", editedFile: file });
    writeFileSync(file, "2");
    expect((await after(stop)).picks.map((p) => p.flowId)).toEqual(["t"]);

    g(repo, "commit", "-qam", "change");
    expect((await after(stop)).picks.map((p) => p.flowId)).toEqual(["d", "t"]);

    await host.feedback({ cardId: "c1", flowId: "d", stage: "deploy", action: "accept" });
    expect((await after(stop)).picks).toEqual([]);

    expect((await after(() => host.onFlowEvent({ type: "finished", runId: "r", flowId: "d", status: "done" }))).picks.map((p) => [p.flowId, p.stage])).toEqual([["v", "verify"]]);

    expect((await after(() => host.onHook({ cardId: "c1", event: "UserPromptSubmit", status: "running" }))).picks).toEqual([]);
  });
});
