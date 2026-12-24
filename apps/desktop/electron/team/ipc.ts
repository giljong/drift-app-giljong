import type { IpcMain } from "electron";
import { writeFile } from "node:fs/promises";
import type { SignIn, TeamChange, TeamService } from "./service";

/** The window's side of the team server. Session tokens stay in this process. */
export function registerTeamIpc(ipc: IpcMain, team: TeamService, deps: { savePath: (name: string) => Promise<string | null> }): void {
  ipc.handle("team:state", () => team.view());
  ipc.handle("team:probe", (_e, url: string) => team.probe(String(url)));
  ipc.handle("team:sign-in", (_e, p: { url: string; how: SignIn }) => team.signIn(String(p?.url), p?.how));
  ipc.handle("team:cancel-sign-in", () => team.cancelSignIn());
  ipc.handle("team:sign-out", (_e, forget: boolean) => team.signOut(forget === true));
  ipc.handle("team:change", (_e, c: TeamChange) => team.change(c));
  ipc.handle("team:settle", (_e, p: { id: string; again: boolean }) => team.settle(String(p?.id), p?.again === true));
  ipc.handle("team:ask", (_e, p: { what: string; args: unknown }) => team.ask(String(p?.what), p?.args));
  ipc.handle("team:refresh", () => team.refresh());
  ipc.handle("team:download", async (_e, p: { workspaceId: string; fileId: string; name: string }) => {
    const to = await deps.savePath(String(p?.name ?? "file"));
    if (!to) return { error: "cancelled" };
    const data = await team.download(String(p.workspaceId), String(p.fileId));
    if (!Buffer.isBuffer(data)) return data;
    return writeFile(to, data).then(() => ({ ok: true as const, path: to }), () => ({ error: "file" }));
  });
}
