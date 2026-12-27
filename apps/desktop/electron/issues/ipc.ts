import type { IpcMain } from "electron";
import type { IssuesService } from "./service";

/** What the window may ask for, by name. Tokens go in with `connect` and never come out. */
export function issueCalls(s: IssuesService) {
  return {
    state: s.view,
    connect: s.connect,
    cancelConnect: s.cancelConnect,
    setAccount: s.setAccount,
    disconnect: s.disconnect,
    check: s.check,
    setWrite: s.setWrite,
    projects: s.projects,
    states: s.states,
    saveLink: s.saveLink,
    removeLink: s.removeLink,
    list: s.list,
    look: s.look,
    prepare: s.prepare,
    take: s.take,
    join: s.join,
    part: s.part,
    draft: s.draft,
    send: s.send,
    settle: s.settle,
  };
}
export type IssueCalls = ReturnType<typeof issueCalls>;

export function registerIssuesIpc(ipc: IpcMain, s: IssuesService): void {
  const calls = issueCalls(s) as unknown as Record<string, (...a: unknown[]) => unknown>;
  ipc.handle("issues:call", async (_e, name: string, args: unknown[]) => {
    if (!Object.hasOwn(calls, name)) return { error: "bad_request" };
    try {
      return await calls[name]!(...(Array.isArray(args) ? args : []));
    } catch (err) {
      console.warn(`[issues] ${name}`, (err as Error)?.name);
      return { error: "bad_request" };
    }
  });
}
