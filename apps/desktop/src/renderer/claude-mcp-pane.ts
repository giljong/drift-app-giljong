/**
 * Read-only MCP server overview for a Claude project folder.
 * Config (scopes) loads instantly; live health from `claude mcp list` fills
 * in afterwards since it takes several seconds.
 */
import { icons } from "./icons.js";
import { t } from "./i18n.js";

type Scope = "local" | "project" | "user" | "drift";
type HealthState = "connected" | "auth" | "failed" | "unknown";

type ServerConfig = {
  name: string;
  scope: Scope;
  type: string;
  target: string;
  envKeys: string[];
  disabled?: boolean;
};

type ServerHealth = {
  name: string;
  target: string;
  state: HealthState;
  detail?: string;
};

export type McpPaneApi = {
  getClaudeMcpConfig: (cwd: string | null) => Promise<{ servers: ServerConfig[] }>;
  checkClaudeMcpHealth: (
    cwd: string | null
  ) => Promise<{ ok: true; servers: ServerHealth[] } | { ok: false; error: string }>;
};

type GroupKey = Scope | "claudeai" | "other";

const GROUP_ORDER: GroupKey[] = ["local", "project", "user", "claudeai", "other", "drift"];

type Row = {
  name: string;
  displayName: string;
  type?: string;
  target: string;
  envKeys: string[];
  disabled?: boolean;
  health?: ServerHealth;
};

function basenamePath(p: string): string {
  const parts = p.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts[parts.length - 1] || p;
}

function shortTarget(r: { type?: string; target: string }): string {
  const t0 = r.target.trim();
  if (!t0) return "";
  if (/^https?:\/\//i.test(t0)) {
    try {
      const u = new URL(t0);
      return u.host + (u.pathname !== "/" ? u.pathname : "");
    } catch {
      return t0;
    }
  }
  // stdio: show executable basename + args, not the full install path.
  const [cmd, ...rest] = t0.split(" ");
  return [basenamePath(cmd), ...rest].join(" ");
}

function shortError(detail: string | undefined): string {
  if (!detail) return "";
  const http = /HTTP \d{3}/.exec(detail);
  if (http) return http[0];
  const clean = detail.replace(/^Failed to connect\s*[—-]?\s*/i, "").trim();
  return clean.length > 60 ? `${clean.slice(0, 57)}…` : clean;
}

export function createMcpPane(api: McpPaneApi) {
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop hidden";
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");
  backdrop.setAttribute("aria-hidden", "true");
  backdrop.innerHTML = `
    <div class="modal is-framed modal-claude-mcp" role="document">
      <header class="mcp-head">
        <h2></h2>
        <button type="button" class="icon ghost mcp-refresh" data-mcp-refresh>${icons.refresh(14)}</button>
        <button type="button" class="icon ghost" data-mcp-close>${icons.close(14)}</button>
      </header>
      <div class="mcp-summary" aria-live="polite"></div>
      <div class="mcp-body"></div>
    </div>`;
  document.body.append(backdrop);

  const titleEl = backdrop.querySelector("h2") as HTMLElement;
  const summaryEl = backdrop.querySelector(".mcp-summary") as HTMLElement;
  const bodyEl = backdrop.querySelector(".mcp-body") as HTMLElement;
  const refreshBtn = backdrop.querySelector("[data-mcp-refresh]") as HTMLButtonElement;
  const closeBtn = backdrop.querySelector("[data-mcp-close]") as HTMLButtonElement;

  let cwd: string | null = null;
  let config: ServerConfig[] = [];
  let health: ServerHealth[] | null = null;
  let healthError: string | null = null;
  let checking = false;
  let loadSeq = 0;
  let showIdleConnectors = false;

  function applyStaticText(): void {
    titleEl.textContent = t("mcp.title");
    refreshBtn.title = t("mcp.refresh");
    refreshBtn.setAttribute("aria-label", t("mcp.refresh"));
    closeBtn.setAttribute("aria-label", t("mcp.close"));
  }

  function isOpen(): boolean {
    return !backdrop.classList.contains("hidden");
  }

  function close(): void {
    backdrop.classList.add("hidden");
    backdrop.setAttribute("aria-hidden", "true");
  }

  async function open(folder: string | null): Promise<void> {
    cwd = folder;
    showIdleConnectors = false;
    applyStaticText();
    backdrop.classList.remove("hidden");
    backdrop.setAttribute("aria-hidden", "false");
    await load();
  }

  async function load(): Promise<void> {
    const seq = ++loadSeq;
    config = [];
    health = null;
    healthError = null;
    checking = true;
    render();
    try {
      const res = await api.getClaudeMcpConfig(cwd);
      if (seq !== loadSeq) return;
      config = res.servers || [];
    } catch {
      config = [];
    }
    render();
    try {
      const res = await api.checkClaudeMcpHealth(cwd);
      if (seq !== loadSeq) return;
      if (res.ok) health = res.servers;
      else healthError = res.error;
    } catch (err) {
      if (seq !== loadSeq) return;
      healthError = err instanceof Error ? err.message : String(err);
    }
    checking = false;
    render();
  }

  function buildGroups(): Map<GroupKey, Row[]> {
    const groups = new Map<GroupKey, Row[]>();
    const push = (k: GroupKey, r: Row) => {
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k)!.push(r);
    };
    const byName = new Map((health || []).map((h) => [h.name, h]));
    const seen = new Set<string>();
    for (const s of config) {
      seen.add(s.name);
      push(s.scope, {
        name: s.name,
        displayName: s.name,
        type: s.type,
        target: s.target,
        envKeys: s.envKeys,
        disabled: s.disabled,
        health: byName.get(s.name),
      });
    }
    for (const h of health || []) {
      if (seen.has(h.name)) continue;
      const isClaudeAi = h.name.startsWith("claude.ai ");
      push(isClaudeAi ? "claudeai" : "other", {
        name: h.name,
        displayName: isClaudeAi ? h.name.slice("claude.ai ".length) : h.name,
        target: isClaudeAi ? "" : h.target,
        envKeys: [],
        health: h,
      });
    }
    return groups;
  }

  function stateOf(r: Row, scope: GroupKey): { cls: string; label: string } {
    if (scope === "drift") return { cls: "builtin", label: "" };
    if (r.disabled) return { cls: "off", label: t("mcp.state.disabled") };
    if (r.health) {
      return { cls: r.health.state, label: t(`mcp.state.${r.health.state}`) };
    }
    if (checking) return { cls: "checking", label: "" };
    return { cls: "unknown", label: t("mcp.state.unknown") };
  }

  function renderRow(r: Row, scope: GroupKey, quiet = false): HTMLElement {
    const li = document.createElement("li");
    li.className = "mcp-row";
    const st = stateOf(r, scope);
    li.dataset.state = st.cls;

    const dot = document.createElement("span");
    dot.className = "mcp-dot";
    dot.setAttribute("aria-hidden", "true");

    const main = document.createElement("div");
    main.className = "mcp-main";
    const name = document.createElement("span");
    name.className = "mcp-name";
    name.textContent = r.displayName;
    main.append(name);

    // Secondary line: the error if failing, else a compact target.
    const err = r.health?.state === "failed" ? shortError(r.health.detail) : "";
    const sub = err || (scope === "drift" ? "" : shortTarget(r));
    if (sub) {
      const subEl = document.createElement("span");
      subEl.className = err ? "mcp-sub is-error" : "mcp-sub";
      subEl.textContent = sub;
      const tip = [r.target, r.envKeys.length ? `env: ${r.envKeys.join(", ")}` : "", r.health?.detail || ""]
        .filter(Boolean)
        .join("\n");
      if (tip) subEl.title = tip;
      main.append(subEl);
    }

    li.append(dot, main);
    // Connected is the default — the dot says enough. Only call out the rest.
    if (st.label && st.cls !== "connected" && !quiet) {
      const state = document.createElement("span");
      state.className = "mcp-state";
      state.textContent = st.label;
      li.append(state);
    }
    li.setAttribute("aria-label", `${r.displayName} — ${st.label || t("mcp.state.checking")}`);
    return li;
  }

  function renderSummary(): void {
    summaryEl.replaceChildren();
    summaryEl.dataset.kind = "";
    if (checking) {
      summaryEl.textContent = t("mcp.checking");
      summaryEl.dataset.kind = "checking";
      return;
    }
    if (healthError) {
      summaryEl.textContent =
        healthError === "claude_not_found"
          ? t("mcp.err.noCli")
          : t("mcp.err.health", { error: shortError(healthError) || healthError.slice(0, 80) });
      summaryEl.title = healthError;
      summaryEl.dataset.kind = "error";
      return;
    }
    const list = health || [];
    const counts: Array<[HealthState, number]> = [
      ["connected", list.filter((h) => h.state === "connected").length],
      ["auth", list.filter((h) => h.state === "auth").length],
      ["failed", list.filter((h) => h.state === "failed").length],
    ];
    for (const [state, n] of counts) {
      if (!n) continue;
      const item = document.createElement("span");
      item.className = "mcp-count";
      item.dataset.state = state;
      item.innerHTML = `<span class="mcp-dot" aria-hidden="true"></span>`;
      item.append(`${t(`mcp.state.${state}`)} ${n}`);
      summaryEl.append(item);
    }
  }

  function render(): void {
    renderSummary();
    refreshBtn.disabled = checking;
    refreshBtn.classList.toggle("is-spinning", checking);

    const groups = buildGroups();
    const sections: HTMLElement[] = [];
    for (const key of GROUP_ORDER) {
      let rows = groups.get(key);
      if (!rows?.length) continue;

      // claude.ai: unused connectors (need auth) fold away by default.
      let idle: Row[] = [];
      if (key === "claudeai") {
        idle = rows.filter((r) => r.health?.state === "auth");
        rows = rows.filter((r) => r.health?.state !== "auth");
      }
      // Problems first so they're seen without scrolling.
      rows = [...rows].sort(
        (a, b) =>
          Number(b.health?.state === "failed") - Number(a.health?.state === "failed")
      );

      const sec = document.createElement("section");
      sec.className = "mcp-group";
      const head = document.createElement("div");
      head.className = "mcp-group-head";
      const label = document.createElement("span");
      label.textContent = t(`mcp.group.${key}`);
      head.append(label);
      const ul = document.createElement("ul");
      ul.className = "mcp-list";
      for (const r of rows) ul.append(renderRow(r, key));

      if (idle.length) {
        const toggle = document.createElement("li");
        toggle.className = "mcp-row mcp-more";
        const btn = document.createElement("button");
        btn.type = "button";
        btn.setAttribute("aria-expanded", showIdleConnectors ? "true" : "false");
        btn.innerHTML = `<span class="mcp-more-chev" aria-hidden="true">${icons.chevronRight(11)}</span>`;
        btn.append(t("mcp.idleConnectors", { n: String(idle.length) }));
        btn.addEventListener("click", () => {
          showIdleConnectors = !showIdleConnectors;
          render();
        });
        toggle.append(btn);
        ul.append(toggle);
        // The toggle already says these need auth — don't repeat it per row.
        if (showIdleConnectors) for (const r of idle) ul.append(renderRow(r, key, true));
      }

      sec.append(head, ul);
      sections.push(sec);
    }
    bodyEl.replaceChildren(...sections);
  }

  refreshBtn.addEventListener("click", () => void load());
  closeBtn.addEventListener("click", close);
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && isOpen()) {
      e.preventDefault();
      close();
    }
  });

  return { open, close, isOpen };
}

export type McpPaneController = ReturnType<typeof createMcpPane>;
