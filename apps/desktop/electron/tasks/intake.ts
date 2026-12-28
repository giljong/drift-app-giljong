/** Only the most recent duration per phase, without paths or request data. */
export function measured<T>(phase: "save" | "create" | "instruct", action: () => T): T {
  const start = performance.now();
  try { return action(); } finally { record(phase, start); }
}
function record(phase: string, start: number) {
  const name = "drift.main." + phase;
  performance.clearMeasures(name);
  performance.measure(name, { start });
}

export async function prepareIntake(project: () => Promise<string>, login: () => Promise<void>) {
  const start = performance.now();
  const [main] = await Promise.all([
    project().finally(() => record("project", start)),
    login().finally(() => record("login", start)),
  ]);
  return main;
}
