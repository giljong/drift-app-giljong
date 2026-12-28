/** PowerShell reports file://localhost/C:/... via OSC 7. Older boards saved the URL pathname. */
export function terminalCwd(cwd: string, local: boolean, platform = process.platform): string {
  return local && platform === "win32" ? cwd.replace(/^\/(?=[a-z]:\/)/i, "") : cwd;
}
