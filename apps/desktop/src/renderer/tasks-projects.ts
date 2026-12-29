/**
 * The project the user is in: the switch in the title bar, and what a project
 * does differently from the general settings. A project is a folder; everything
 * else about it is worked out from its tasks (src/shared/task-waits.ts).
 */
import { projectEnvHtml, readProjectEnv } from "./tasks-env.js";
import type { TasksBridge } from "../../electron/preload";
import { AUTO_PROFILE, HANDOFF_MODES, TASK_ROLES, settingsFor, type ProjectSettings, type TaskPolicy, type TaskRole, type TaskSettings } from "../shared/task-core.js";
import { getLocale, t } from "./i18n.js";
import { identity, type ProjectAccess } from "../shared/project-access.js";
import { capGit, GIT_LEVELS } from "../shared/git-policy.js";
import { icons } from "./icons.js";
import { esc, shortPath } from "./tasks-format.js";
import { showToast } from "./toast.js";

/** Names for projects that share one, with the nearest folder above that differs. */
export function tellApart(all: ReadonlyArray<{ dir: string; name: string }>): Map<string, string> {
  const same = new Map<string, string[]>();
  for (const p of all) same.set(p.name, [...(same.get(p.name) ?? []), p.dir]);
  const out = new Map<string, string>();
  for (const [name, dirs] of same) {
    if (dirs.length < 2) continue;
    const up = dirs.map((d) => d.split(/[\\/]/).filter(Boolean).slice(0, -1).reverse());
    const deep = Math.max(...up.map((u) => u.length));
    let k = 0;
    while (k < deep - 1 && new Set(up.map((u) => u[k] ?? "")).size < dirs.length) k++;
    // No single level may tell them all apart: then the way from the top of what differs does.
    const alone = new Set(up.map((u) => u[k] ?? "")).size === dirs.length;
    dirs.forEach((d, i) => { const way = alone ? up[i]![k] : up[i]!.slice(0, k + 1).reverse().join("/"); out.set(d, way ? `${name} · ${way}` : name); });
  }
  return out;
}

export type ProjectRow = { id: string; name: string; path: string; need: number; live: number };
/** What the switch works on: folders in personal mode, the server's projects in team mode. */
export type ProjectSource = {
  rows: () => ProjectRow[];
  current: () => string;
  pick: (id: string) => void;
  add?: () => void;
  settings?: (id: string) => void;
};

export const folderName = (dir: string): string => dir.split(/[\\/]/).filter(Boolean).pop() ?? dir;

/** A project's own colour and letter: the same everywhere, worked out from where it is. */
export function projectMark(id: string, name: string): string {
  let h = 0;
  for (const c of id) h = (h * 31 + c.codePointAt(0)!) >>> 0;
  return `<i class="pj-mark" style="--hue:${(h % 24) * 15}" aria-hidden="true">${esc([...name.trim()][0]?.toUpperCase() ?? "?")}</i>`;
}

const DOCK_KEY = "drift.projects.order";
/** `list` with `id` right before or after `at`. */
export function moved(list: readonly string[], id: string, at: string, after: boolean): string[] {
  const rest = list.filter((x) => x !== id);
  const i = rest.indexOf(at);
  return i < 0 || id === at ? [...list] : [...rest.slice(0, i + (after ? 1 : 0)), id, ...rest.slice(i + (after ? 1 : 0))];
}
/**
 * The projects as a row above the work, always in sight: one click goes into another one, and what waits or runs
 * in the others shows without going there. New ones come last, so nothing moves under the pointer.
 */
export function mountProjectDock(host: HTMLElement, source: () => ProjectSource | null) {
  let order: string[] = [];
  let shown = "";
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(DOCK_KEY) ?? "[]");
    if (Array.isArray(kept)) order = kept.filter((x): x is string => typeof x === "string");
  } catch {
    /* no storage */
  }
  host.setAttribute("role", "navigation");
  const keep = (): void => {
    try {
      localStorage.setItem(DOCK_KEY, JSON.stringify(order.slice(-300)));
    } catch {
      /* no storage */
    }
  };
  /** Puts a project before or after another one, where the user wants it. */
  function place(id: string, at: string, after: boolean): void {
    if (id === at) return;
    order = moved(order, id, at, after);
    keep();
    render();
  }

  function render(): void {
    const s = source();
    const rows = s?.rows() ?? [];
    host.classList.toggle("hidden", !rows.length);
    if (!s || !rows.length) return;
    host.setAttribute("aria-label", t("space.dock"));
    const news = rows.filter((r) => !order.includes(r.id)).map((r) => r.id);
    if (news.length) {
      order.push(...news);
      keep();
    }
    const now = s.current();
    const sum = rows.reduce((a, r) => ({ need: a.need + r.need, live: a.live + r.live }), { need: 0, live: 0 });
    const item = (id: string, name: string, tip: string, mark: string, n: { need: number; live: number }): string => {
      const says = [n.need ? t("space.need", { name, n: String(n.need) }) : "", n.live ? t("space.live", { name, n: String(n.live) }) : ""].filter(Boolean);
      return `<button type="button" data-dock="${esc(id)}"${id ? ` draggable="true" aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"` : ""} aria-current="${id === now}" aria-label="${esc(says.join(", ") || name)}" title="${esc([tip, ...says, id ? t("space.dockMove") : ""].filter(Boolean).join("\n"))}">${mark}<span>${esc(name)}</span>${n.need ? `<em class="is-need">${n.need}</em>` : ""}${n.live ? `<em class="is-live">${n.live}</em>` : ""}</button>`;
    };
    const html = `${item("", t("space.all"), t("space.allTitle"), icons.layers(13), sum)}<div class="pj-dock-list">${[...rows].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id)).map((r) => item(r.id, r.name, r.path || r.name, projectMark(r.id, r.name), r)).join("")}</div>${s.add ? `<button type="button" data-dock-add title="${esc(t("space.add"))}" aria-label="${esc(t("space.add"))}">${icons.plus(13)}</button>` : ""}`;
    if (html === shown) return;
    const held = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-dock]");
    const focus = held && host.contains(held) ? held.dataset.dock : undefined;
    const left = host.querySelector(".pj-dock-list")?.scrollLeft ?? 0;
    const went = host.dataset.now !== now;
    shown = html;
    host.dataset.now = now;
    host.innerHTML = html;
    host.querySelector(".pj-dock-list")!.scrollLeft = left;
    if (went) host.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (focus !== undefined) host.querySelector<HTMLElement>(`[data-dock="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
  }
  host.addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("button");
    const s = source();
    if (!el || !s) return;
    if (el.dataset.dock !== undefined) s.pick(el.dataset.dock);
    else s.add?.();
  });
  host.addEventListener("keydown", (e) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    const all = [...host.querySelectorAll<HTMLElement>("button")];
    const i = all.indexOf(document.activeElement as HTMLElement);
    if (i < 0) return;
    e.preventDefault();
    const id = all[i]!.dataset.dock;
    if (e.altKey) {
      const next = all[i + step]?.dataset.dock;
      if (id && next) place(id, next, step > 0);
      host.querySelector('.pj-dock-list :focus')?.scrollIntoView({ block: "nearest", inline: "nearest" });
      return;
    }
    all[(i + step + all.length) % all.length]!.focus();
  });
  let held = "";
  const over = (e: DragEvent): { el: HTMLElement; after: boolean } | null => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-dock]");
    if (!held || !el?.dataset.dock) return null;
    const box = el.getBoundingClientRect();
    return { el, after: e.clientX > box.left + box.width / 2 };
  };
  const unmark = (): void => host.querySelectorAll("[data-drop]").forEach((x) => x.removeAttribute("data-drop"));
  host.addEventListener("dragstart", (e) => {
    held = (e.target as HTMLElement).closest<HTMLElement>("[data-dock]")?.dataset.dock ?? "";
    if (!held || !e.dataTransfer) return;
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/x-drift-project", held);
  });
  host.addEventListener("dragover", (e) => {
    const at = over(e);
    if (!at) return;
    e.preventDefault();
    unmark();
    if (at.el.dataset.dock !== held) at.el.dataset.drop = at.after ? "after" : "before";
  });
  host.addEventListener("drop", (e) => {
    const at = over(e);
    if (!at) return;
    e.preventDefault();
    unmark();
    place(held, at.el.dataset.dock!, at.after);
  });
  host.addEventListener("dragend", () => { held = ""; unmark(); });
  host.addEventListener("wheel", (e) => {
    const list = host.querySelector(".pj-dock-list");
    if (list && Math.abs(e.deltaY) > Math.abs(e.deltaX)) list.scrollLeft += e.deltaY;
  }, { passive: true });
  return { render };
}

export function mountProjectSwitch(host: HTMLElement, source: () => ProjectSource | null) {
  let pop: HTMLElement | null = null;
  let find = "";

  const badge = (r: Pick<ProjectRow, "need" | "live">): string =>
    `${r.need ? `<em class="is-need" title="${esc(t("task.view.nNeed", { n: String(r.need) }))}">${r.need}</em>` : ""}${r.live ? `<em class="is-live" title="${esc(t("task.view.nLive", { n: String(r.live) }))}">${r.live}</em>` : ""}`;

  function render(): void {
    const s = source();
    host.classList.toggle("hidden", !s);
    if (!s) return close();
    const rows = s.rows();
    const now = rows.find((r) => r.id === s.current());
    host.innerHTML = `<button type="button" class="pj-switch" aria-haspopup="dialog" aria-expanded="${Boolean(pop)}" title="${esc(now ? now.path || now.name : t("project.switchTip"))}">${now ? icons.folder(13) : icons.layers(13)}<span>${esc(now?.name ?? t("project.all"))}</span>${icons.chevronDown(11)}</button>`;
    host.querySelector("button")!.onclick = () => (pop ? close() : open());
    if (pop) list();
  }

  function list(): void {
    const s = source();
    const box = pop?.querySelector<HTMLElement>("[data-pj-list]");
    if (!s || !box) return;
    const words = find.toLowerCase().trim();
    const rows = s.rows().filter((r) => `${r.name} ${r.path}`.toLowerCase().includes(words));
    const all = s.rows().reduce((a, r) => ({ need: a.need + r.need, live: a.live + r.live }), { need: 0, live: 0 });
    const row = (id: string, name: string, path: string, n: { need: number; live: number }): string =>
      `<div class="pj-row"><button type="button" data-pj="${esc(id)}" aria-current="${id === s.current()}"><span><b>${esc(name)}</b>${path ? `<small>${esc(shortPath(path, 3))}</small>` : ""}</span>${badge(n)}${id === s.current() ? icons.check(13) : ""}</button>${id && s.settings ? `<button type="button" class="icon ghost" data-pj-set="${esc(id)}" title="${esc(t("project.settings"))}" aria-label="${esc(`${name}: ${t("project.settings")}`)}">${icons.settings(13)}</button>` : ""}</div>`;
    box.innerHTML = `${words ? "" : row("", t("project.all"), "", all)}${rows.map((r) => row(r.id, r.name, r.path, r)).join("")}${words && !rows.length ? `<p class="tk-hint">${esc(t("project.none"))}</p>` : ""}`;
  }

  function open(): void {
    const s = source();
    if (!s || pop) return;
    find = "";
    pop = document.createElement("div");
    pop.className = "pj-pop";
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", t("project.switchTip"));
    pop.innerHTML = `<input type="search" spellcheck="false" placeholder="${esc(t("project.find"))}" aria-label="${esc(t("project.find"))}"/><div data-pj-list></div>${s.add ? `<button type="button" class="ghost pj-add" data-pj-add>${icons.folderPlus(13)}<span>${esc(t("project.add"))}</span></button>` : ""}`;
    const at = host.getBoundingClientRect();
    pop.style.left = `${Math.min(at.left, window.innerWidth - 340)}px`;
    pop.style.top = `${at.bottom + 6}px`;
    document.body.append(pop);
    render();
    const input = pop.querySelector("input")!;
    input.focus();
    input.oninput = () => {
      find = input.value;
      list();
    };
    pop.addEventListener("click", (e) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>("button");
      const src = source();
      if (!el || !src) return;
      close();
      if (el.dataset.pj !== undefined) src.pick(el.dataset.pj);
      else if (el.dataset.pjSet) src.settings?.(el.dataset.pjSet);
      else src.add?.();
    });
    pop.addEventListener("keydown", (e) => {
      const buttons = [...pop!.querySelectorAll<HTMLElement>("[data-pj]")];
      const i = buttons.indexOf(document.activeElement as HTMLElement);
      if (e.key === "Escape") {
        e.stopPropagation();
        close();
        host.querySelector("button")?.focus();
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const next = i + (e.key === "ArrowDown" ? 1 : -1);
        if (next < 0) input.focus();
        else buttons[Math.min(next, buttons.length - 1)]?.focus();
      } else if (e.key === "Enter" && e.target === input && !e.isComposing) {
        e.preventDefault();
        buttons[0]?.click();
      }
    });
    window.addEventListener("pointerdown", outside, true);
  }
  function outside(e: Event): void {
    const el = e.target as Node;
    if (!pop?.contains(el) && !host.contains(el)) close();
  }
  function close(): void {
    if (!pop) return;
    window.removeEventListener("pointerdown", outside, true);
    pop.remove();
    pop = null;
    host.querySelector("button")?.setAttribute("aria-expanded", "false");
  }

  return {
    render,
    toggle: () => (pop ? close() : open()),
    /** Next or previous project, the overview included. */
    step(by: 1 | -1): void {
      const s = source();
      if (!s) return;
      const ids = ["", ...s.rows().map((r) => r.id)];
      s.pick(ids[(Math.max(0, ids.indexOf(s.current())) + by + ids.length) % ids.length]!);
    },
  };
}

// ── settings of one project ───────────────────────────────────────────────

const CHOICES = { git: GIT_LEVELS, decisions: ["ask", "recommend", "auto"], qa: ["auto", "always", "off"], delegation: ["auto", "off"], handoff: [...HANDOFF_MODES], permission: ["cli", "ask", "edits", "auto"] } as const;
type Choice = keyof typeof CHOICES;

/** One of the project's other folders. The field is what is read back when the form is saved. */
export const joinOptions = (others: Array<{ dir: string; name: string }>): string =>
  `<option value="">${esc(t("space.alsoProject"))}</option>${others.map((o) => `<option value="${esc(o.dir)}">${esc(`${o.name} · ${shortPath(o.dir, 2)}`)}</option>`).join("")}`;
export const alsoRow = (d: string): string =>
  `<li><input type="hidden" data-pj-folder value="${esc(d)}"/><span title="${esc(d)}">${esc(shortPath(d, 4))}</span><button type="button" class="icon ghost" data-pj-drop title="${esc(t("space.alsoDrop", { name: folderName(d) }))}" aria-label="${esc(t("space.alsoDrop", { name: folderName(d) }))}">${icons.close(11)}</button></li>`;

export function projectSettingsHtml(s: TaskSettings, dir: string, used: boolean, others: Array<{ dir: string; name: string }> = []): string {
  const p: ProjectSettings & ProjectAccess = s.projects[dir] ?? {};
  const ko = getLocale() === "ko";
  const accounts = new Map(s.profiles.map(x => [identity(s, x), s.connections.find(c => c.id === x.connection)?.label || x.label]));
  const opts = (rows: Array<[string, string]>, now: string): string => rows.map(([v, l]) => `<option value="${esc(v)}"${v === now ? " selected" : ""}>${esc(l)}</option>`).join("");
  const general = (what: string): string => t("project.general", { what });
  const profile = (id: string | undefined): string => (id === AUTO_PROFILE ? t("task.set.autoPick") : (s.profiles.find((x) => x.id === id)?.label ?? ""));
  const role = (r: TaskRole): string =>
    `<label class="tk-field"><span>${esc(t(`task.role.${r}`))}</span><select data-pj-role="${r}">${opts([["", general(profile(s.roles[r] ?? s.defaultProfileId))], [AUTO_PROFILE, t("task.set.autoPick")], ...s.profiles.map((x): [string, string] => [x.id, x.label])], p.roles?.[r] ?? "")}</select></label>`;
  const choice = (k: Choice): string =>
    `<label class="tk-field"><span>${esc(t(`task.opt.${k}`))}</span><select data-pj-policy="${k}">${opts([["", general(t(`task.opt.${k}.${s.policy[k]}`))], ...CHOICES[k].filter(v => k !== "git" || capGit(s.policy.git, v as typeof s.policy.git) === v).map((v): [string, string] => [v, t(`task.opt.${k}.${v}`)])], p.policy?.[k] ?? "")}</select></label>`;
  const yes = (key: string, label: string, now: boolean | undefined, base: boolean): string =>
    `<label class="tk-field"><span>${esc(label)}</span><select data-pj-yes="${key}">${opts([["", general(t(base ? "project.on" : "project.off"))], ["true", t("project.on")], ["false", t("project.off")]], now === undefined ? "" : String(now))}</select></label>`;
  const same = t("project.same");
  /** One group: closed it says only what this project does differently. Its fields stay in the page, so all of them are saved. */
  const group = (id: string, title: string, own: string[], html: string, none = same): string => {
    const says = own.filter(Boolean);
    return `<details class="pj-set" data-pj-group="${id}"><summary><h3>${esc(title)}</h3><span${says.length ? "" : ' class="is-same"'}>${esc(says.slice(0, 2).join(" · ") || none)}${says.length > 2 ? ` ${esc(t("task.stand.more", { n: String(says.length - 2) }))}` : ""}</span></summary><div class="pj-set-body">${html}</div></details>`;
  };
  const own = (...ks: Choice[]): string[] => ks.map((k) => (p.policy?.[k] ? `${t(`task.opt.${k}`)}: ${t(`task.opt.${k}.${p.policy[k]}`)}` : ""));
  const said = (label: string, now: boolean | undefined): string => (now === undefined ? "" : `${label}: ${t(now ? "project.on" : "project.off")}`);
  const env = p.env ?? {};
  const access = `<h4>${ko ? "자료를 볼 수 있는 계정" : "Accounts that may see this project"}</h4>
      <label class="tk-check"><input type="checkbox" data-restrict ${p.allowedAccounts ? "checked" : ""}>${ko ? "선택한 계정으로만 업무 실행" : "Allow only selected accounts"}</label>
      <div class="tk-grid">${[...accounts].map(([key,label]) => `<label class="tk-check"><input type="checkbox" data-access value="${esc(key)}" ${p.allowedAccounts?.includes(key) ? "checked" : ""}>${esc(label)}</label>`).join("")}</div>
      <label class="tk-field"><span>${ko ? "자동 인계 시 자료 전달" : "Automatic transfer"}</span><select data-transfer>${opts([
        ["listed", ko ? "허용한 다른 제공사 포함" : "Include allowed providers"],
        ["account", ko ? "같은 서비스의 다른 계정만" : "Another account on the same service"],
        ["model", ko ? "같은 모델의 다른 실행 도구만" : "Another runtime for the same model"],
      ], p.transfer ?? "listed")}</select></label>`;
  return `<p class="tk-hint">${esc(t("project.policyHint"))}</p>
    <section class="tk-sec"><label class="tk-field pj-set-name"><span>${esc(t("project.name"))}</span><input data-pj-name maxlength="60" value="${esc(p.name || folderName(dir))}" data-folder-name="${esc(folderName(dir))}"/></label></section>
    ${group("check", t("task.new.g.check"), [...own("decisions", "qa"), said(t("task.opt.autoFix"), p.policy?.autoFix), said(t("task.opt.confirmResult"), p.policy?.confirmResult)],
      choice("decisions") + choice("qa") + yes("autoFix", t("task.opt.autoFix"), p.policy?.autoFix, s.policy.autoFix) + yes("confirmResult", t("task.opt.confirmResult"), p.policy?.confirmResult, s.policy.confirmResult))}
    ${group("may", t("task.new.g.may"), [...own("permission", "git"), said(t("project.worktree"), p.worktree)],
      `${choice("permission")}${choice("git")}<p class="tk-hint">${esc(t("task.git.scope"))}</p>${yes("worktree", t("task.opt.worktree"), p.worktree, false)}`)}
    ${group("who", t("project.g.who"), [...TASK_ROLES.filter((r) => p.roles?.[r]).map((r) => `${t(`task.role.${r}`)}: ${profile(p.roles![r])}`), ...own("delegation", "handoff"), p.allowedAccounts ? t("project.onlyAccounts", { n: String(p.allowedAccounts.length) }) : "", p.transfer && p.transfer !== "listed" ? (ko ? "자동 인계 제한" : "Transfer limited") : ""],
      `${choice("delegation")}${choice("handoff")}<h4>${esc(t("task.set.roles"))}</h4><div class="pj-roles">${TASK_ROLES.map(role).join("")}</div>${access}`)}
    ${group("folder", t("project.g.folder"), [shortPath(dir, 3), p.also?.length ? t("project.nFolders", { n: String(p.also.length) }) : "", said(t("project.memory"), p.memory)],
      `<p class="tk-hint pj-path">${esc(dir)}</p><h4>${esc(t("space.also"))}</h4><p class="tk-hint">${esc(t("space.alsoHint"))}</p><ul class="pj-also" data-pj-also>${(p.also ?? []).map(alsoRow).join("")}</ul>
      <div class="tk-actions"><button type="button" class="ghost tk-btn" data-pj-also-add>${icons.folderPlus(12)}${esc(t("space.alsoAdd"))}</button><select class="tk-btn${others.length ? "" : " hidden"}" data-pj-join aria-label="${esc(t("space.alsoProject"))}">${joinOptions(others)}</select></div>
      ${yes("memory", t("task.opt.memory"), p.memory, s.memory)}`)}
    ${group("env", t("project.g.env"), [env.setup ? t("project.env.setup") : "", env.dev ? t("project.env.dev") : "", env.copy?.length ? t("project.env.nCopy", { n: String(env.copy.length) }) : "", env.vars && Object.keys(env.vars).length ? t("project.env.nVars", { n: String(Object.keys(env.vars).length) }) : "", env.cleanup ? t("project.env.cleanup") : "", env.keepServer ? t("project.env.keep") : ""],
      projectEnvHtml(p.env), t("project.unset"))}
    ${used || !s.projects[dir] ? "" : `<div class="pj-set-end"><button type="button" class="ghost tk-btn" data-pj-remove>${esc(t("project.remove"))}</button><p class="tk-hint">${esc(t("project.removeHint"))}</p></div>`}`;
}

/** What the form says, next to what was set before. Empty choices follow the general settings again. */
export function readProjectForm(host: HTMLElement, stored?: ProjectSettings): ProjectSettings {
  const out: ProjectSettings & ProjectAccess = {};
  if (host.querySelector<HTMLInputElement>("[data-restrict]")?.checked)
    out.allowedAccounts = [...host.querySelectorAll<HTMLInputElement>("[data-access]:checked")].map(x => x.value);
  const transfer = host.querySelector<HTMLSelectElement>("[data-transfer]")?.value;
  if (transfer === "account" || transfer === "model") out.transfer = transfer;
  const named = host.querySelector<HTMLInputElement>("[data-pj-name]");
  const name = named?.value.trim();
  // The name of the folder is what it is called anyway: kept only when it was set to that before.
  if (name && (name !== named!.dataset.folderName || stored?.name === name)) out.name = name;
  const policy: Partial<TaskPolicy> = {};
  host.querySelectorAll<HTMLSelectElement>("[data-pj-role]").forEach((el) => { if (el.value) (out.roles ??= {})[el.dataset.pjRole as TaskRole] = el.value; });
  host.querySelectorAll<HTMLSelectElement>("[data-pj-policy]").forEach((el) => { if (el.value) Object.assign(policy, { [el.dataset.pjPolicy!]: el.value }); });
  host.querySelectorAll<HTMLSelectElement>("[data-pj-yes]").forEach((el) => {
    if (!el.value) return;
    const on = el.value === "true";
    const key = el.dataset.pjYes!;
    if (key === "worktree" || key === "memory") out[key] = on;
    else Object.assign(policy, { [key]: on });
  });
  const also = [...host.querySelectorAll<HTMLInputElement>("[data-pj-folder]")].map((el) => el.value);
  if (also.length) out.also = also;
  if (Object.keys(policy).length) out.policy = policy;
  const env = readProjectEnv(host, stored?.env);
  if (env) out.env = env;
  return out;
}

/** Saves on top of what is stored now: other places may have changed other things. `was`: what the form was filled with. */
let saving: Promise<unknown> = Promise.resolve();
/** One after the other: the first one makes the project that the next one changes. */
export function saveProject(...a: Parameters<typeof keepProject>): Promise<TaskSettings> {
  const p = saving.then(() => keepProject(...a));
  saving = p.catch(() => undefined);
  return p;
}
async function keepProject(api: TasksBridge, dir: string, next: ProjectSettings | null, problems: readonly string[] = [], before?: () => ProjectSettings | undefined): Promise<TaskSettings> {
  // Asked only now: the save before this one may have failed.
  const was = before?.();
  const { settings } = await api.state();
  const projects = { ...settings.projects };
  if (next) projects[dir] = next;
  else delete projects[dir];
  const base = next && was ? { ...settings, projects: { ...settings.projects, [dir]: was } } : settings;
  const saved = await api.saveSettings({ ...settings, projects }, base);
  // Removed meanwhile: the removal is the later word, and nothing to complain about.
  if (next && was && !saved.projects[dir]) return saved;
  if (next && !saved.projects[dir]) showToast(t("project.notKept"), "error", { detail: t("project.notKept.detail"), ms: 9000 });
  else if (problems.length) showToast(t("project.env.bad"), "error", { detail: problems.slice(0, 6).join("\n"), ms: 9000 });
  else showToast(t("task.set.saved"), "ok", { ms: 1500 });
  return saved;
}
export { settingsFor };
