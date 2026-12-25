import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parsePs, readMachine, readTreeUse, shouldHold, treeUse, type Machine } from "../electron/tasks/resources";

const machine = (m: Partial<Machine> = {}): Machine => ({ at: 0, cores: 8, load1: 1, memory: "ok", diskFreeMb: 50_000, ...m });

describe("holding a task back", () => {
  it("waits for disk always, for memory and CPU only while something runs", () => {
    expect(shouldHold(machine(), 5)).toBeNull();
    expect(shouldHold(machine({ diskFreeMb: 2047 }), 0)).toBe("disk");
    expect(shouldHold(machine({ diskFreeMb: 2048 }), 0)).toBeNull();
    expect(shouldHold(machine({ diskFreeMb: undefined }), 1)).toBeNull();
    expect(shouldHold(machine({ memory: "critical", load1: 99 }), 0)).toBeNull();
    expect(shouldHold(machine({ memory: "critical" }), 1)).toBe("memory");
    expect(shouldHold(machine({ memory: "tight" }), 1)).toBeNull();
    expect(shouldHold(machine({ memory: "tight" }), 2)).toBe("memory");
    expect(shouldHold(machine({ load1: 16 }), 1)).toBeNull();
    expect(shouldHold(machine({ load1: 16.1 }), 1)).toBe("cpu");
  });
});

describe("what processes use", () => {
  const out = "  PID  PPID  %CPU    RSS\n 10 1 1.5 1024\n 11 10 2,0 2048\n 12 11 0.0 1024\n 20 1 5.0 4096\n 30 31 1.0 1024\n 31 30 1.0 1024\nnonsense\n";

  it("reads ps and adds up a tree, each process once", () => {
    const table = parsePs(out);
    expect(table.size).toBe(6);
    expect(table.get(11)).toEqual({ ppid: 10, cpu: 2, memMb: 2 });
    expect(treeUse([10], table)).toEqual({ cpu: 3.5, memMb: 4, processes: 3 });
    expect(treeUse([10, 11, 10, 99], table)).toEqual({ cpu: 3.5, memMb: 4, processes: 3 });
    expect(treeUse([30], table)).toEqual({ cpu: 2, memMb: 2, processes: 2 });
    expect(treeUse([], table)).toEqual({ cpu: 0, memMb: 0, processes: 0 });
  });

  it.skipIf(process.platform === "win32")("asks the system for several groups", async () => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    try {
      const use = await readTreeUse({ me: [process.pid], child: [child.pid!], none: [] });
      expect(use.child.processes).toBe(1);
      expect(use.me.processes).toBeGreaterThan(1);
      expect(use.me.memMb).toBeGreaterThan(0);
      expect(use.none.processes).toBe(0);
    } finally {
      child.kill();
    }
  });
});

describe("this computer", () => {
  it("answers, also for a folder that does not exist yet", async () => {
    const m = await readMachine(path.join(os.tmpdir(), "drift-none", "deeper"));
    expect(m.cores).toBeGreaterThan(0);
    expect(m.diskFreeMb).toBeGreaterThan(0);
    expect(["ok", "tight", "critical"]).toContain(m.memory);
    expect(m.freeMemMb === undefined).toBe(process.platform === "darwin");
  });
});
