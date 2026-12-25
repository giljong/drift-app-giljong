import type { AgentProfile, TaskSettings } from "./task-core";

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Field by field: what `next` changed since `base` is taken over, everything else stays as it is now. */
function fields<T extends object>(now: T, base: Partial<T>, next: T): T {
  const out = { ...now } as Record<string, unknown>;
  const [b, n] = [base as Record<string, unknown>, next as Record<string, unknown>];
  for (const k of new Set([...Object.keys(b), ...Object.keys(n)])) {
    if (same(b[k], n[k])) continue;
    if (n[k] === undefined) delete out[k];
    else out[k] = n[k];
  }
  return out as T;
}

/**
 * Settings are edited in several places at once (settings, projects, services, the guide). `base` is what the
 * writer had read: only what it changed since is written, so nobody undoes what another place saved meanwhile.
 * Services are saved on their own (saveConnection), never from here.
 */
export function mergeSettings(now: TaskSettings, base: TaskSettings, next: TaskSettings): TaskSettings {
  const profiles: AgentProfile[] = [];
  for (const p of now.profiles) {
    const [b, n] = [base.profiles.find((x) => x.id === p.id), next.profiles.find((x) => x.id === p.id)];
    if (b && !n) continue; // removed there
    profiles.push(n ? fields(p, b ?? p, n) : p);
  }
  for (const n of next.profiles) if (!base.profiles.some((x) => x.id === n.id) && !now.profiles.some((x) => x.id === n.id)) profiles.push(n);
  return {
    ...fields(now, base, next),
    connections: now.connections,
    profiles,
    roles: fields(now.roles, base.roles, next.roles),
    policy: fields(now.policy, base.policy, next.policy),
    projects: fields(now.projects, base.projects, next.projects),
  };
}

/** A command that cannot be kept as it was written (too long) does not take the stored one with it. */
export function keepCommands(asked: TaskSettings, made: TaskSettings, now: TaskSettings): TaskSettings {
  return {
    ...made,
    profiles: made.profiles.map((p) => {
      const old = now.profiles.find((x) => x.id === p.id);
      const lost = !p.command && asked.profiles.find((x) => x.id === p.id)?.command;
      return lost && old?.command && old.agent === p.agent ? { ...p, command: old.command } : p;
    }),
  };
}
