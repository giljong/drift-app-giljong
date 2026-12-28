import type { AgentProfile, ProjectSettings, TaskSettings } from "./task-core";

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

/** The program and the place an AI runs in: the leave to choose it automatically was given for these. */
const runsAs = (p: AgentProfile): unknown => [p.agent, p.connection, p.configDir, p.command, p.runtime];

function profile(now: AgentProfile, base: AgentProfile, next: AgentProfile): AgentProfile {
  const out = fields(now, base, next);
  const given = next.auto && !base.auto ? next : now;
  if (!same(runsAs(out), runsAs(given))) delete out.auto;
  return out;
}

/** Folder by folder, and within one field by field. What was removed meanwhile stays removed. */
function projects(now: TaskSettings["projects"], base: TaskSettings["projects"], next: TaskSettings["projects"]): TaskSettings["projects"] {
  const out = { ...now };
  for (const dir of new Set([...Object.keys(base), ...Object.keys(next)])) {
    const [b, n, p] = [base[dir], next[dir], now[dir]];
    if (!n) {
      if (b) delete out[dir];
    } else if (p || !b) {
      const made: ProjectSettings = fields(p ?? {}, b ?? {}, n);
      for (const part of ["env", "roles", "policy"] as const) {
        if (same(b?.[part], n[part])) continue;
        const one = fields<object>(p?.[part] ?? {}, b?.[part] ?? {}, n[part] ?? {});
        if (Object.keys(one).length) Object.assign(made, { [part]: one });
        else delete made[part];
      }
      out[dir] = made;
    }
  }
  return out;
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
    profiles.push(n ? profile(p, b ?? p, n) : p);
  }
  for (const n of next.profiles) if (!base.profiles.some((x) => x.id === n.id) && !now.profiles.some((x) => x.id === n.id)) profiles.push(n);
  return {
    ...fields(now, base, next),
    connections: now.connections,
    profiles,
    roles: fields(now.roles, base.roles, next.roles),
    policy: fields(now.policy, base.policy, next.policy),
    projects: projects(now.projects, base.projects, next.projects),
  };
}

/** A command or model that cannot be kept as it was written (too long, no such name) does not take the stored one with it. */
export function keepCommands(asked: TaskSettings, made: TaskSettings, now: TaskSettings): TaskSettings {
  return {
    ...made,
    profiles: made.profiles.map((p) => {
      const old = now.profiles.find((x) => x.id === p.id);
      const said = asked.profiles.find((x) => x.id === p.id);
      if (!old || old.agent !== p.agent) return p;
      return {
        ...p,
        ...(!p.command && said?.command && old.command ? { command: old.command } : {}),
        ...(!p.model && said?.model && old.model && old.connection === p.connection ? { model: old.model } : {}),
      };
    }),
  };
}
