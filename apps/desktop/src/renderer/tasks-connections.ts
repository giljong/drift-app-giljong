/** Settings › AI team › connected services: address, key, model, and what the service proved it can do. */
import type { TasksBridge } from "../../electron/preload";
import type { ServiceInfo } from "../../electron/tasks/service";
import { CONNECTION_AUTHS, CONNECTION_PRESETS, connectionState, EFFORTS, cleanBaseUrl, MODEL_RE, providerOf, providerUrls, type ConnectionApi, type Connection } from "../shared/connections.js";
import type { TaskSettings } from "../shared/task-core.js";
import { modelIds } from "../shared/provider-models.js";
import { providerText as pt, providerError } from "./provider-i18n.js";
import { t } from "./i18n.js";
import { icons } from "./icons.js";
import { esc } from "./tasks-format.js";
import { showToast } from "./toast.js";

type State = { settings: TaskSettings; services: Record<string, ServiceInfo> };

export function mountConnections(host: HTMLElement, api: TasksBridge, onSaved: (s: State) => void) {
  let state: State | null = null;
  /** The service being edited; its key field is never filled from the store. */
  let edit: Connection | null = null;
  let note = "";
  let busy = false;

  const options = (values: Array<[string, string]>, now: string): string => values.map(([v, l]) => `<option value="${esc(v)}"${v === now ? " selected" : ""}>${esc(l)}</option>`).join("");
  const money = (n: number): string => `$${n < 1 ? n.toFixed(3) : n.toFixed(2)}`;

  function resultsHtml(c: Connection): string {
    const can = c.check ? (["reply", "stream", "tools", "images"] as const).map((k) => `<span class="${c.check![k] ? "tk-ok" : "tk-rest"}">${esc(k === "reply" ? pt("reply") : t(`task.ai.can.${k}`))} ${c.check![k] === null ? "–" : c.check![k] ? "✓" : "✕"}</span>`).join("") : "";
    return can ? `<small class="tk-can" data-verified>${can}</small>` : "";
  }

  function rowHtml(c: Connection): string {
    const info = state!.services[c.id];
    const st = info?.state ?? connectionState(c, false);
    const use = info?.use;
    return `
      <div class="tk-service" data-service="${esc(c.id)}">
        <div class="tk-service-main">
          <b>${esc(c.label)}</b><span class="tk-pill ${st === "ready" ? "tk-ok" : "tk-need"}">${esc(st === "ready" ? pt("passed") : t(`task.ai.state.${st}`))}</span>
          <small>${esc([c.model, c.api, new URL(c.baseUrl).host].filter(Boolean).join(" · "))}</small>
          ${resultsHtml(c)}
          ${c.check?.error ? `<small class="tk-warn">${esc(providerError(c.check.error))}</small>` : ""}
          ${use?.calls ? `<small>${esc(t(c.prices ? "task.ai.use" : "task.ai.useTokens", { n: String(use.calls), usd: money(use.usd), tokens: String(Math.round((use.input + use.output + use.cacheRead + use.cacheWrite) / 1000)) }))}${c.monthlyUsd ? ` / ${money(c.monthlyUsd)}` : ""}${info?.overLimit ? ` · <span class="tk-warn">${esc(t("task.ai.over"))}</span>` : ""}</small>` : ""}
        </div>
        <button type="button" class="ghost tk-btn" data-edit>${esc(t("task.ai.edit"))}</button>
      </div>`;
  }

  function formHtml(c: Connection): string {
    const hasKey = state!.services[c.id]?.hasKey ?? false;
    const field = (name: string, label: string, value: string, attrs = ""): string =>
      `<label class="tk-field"><span>${esc(label)}</span><input data-c="${name}" spellcheck="false" autocomplete="off" value="${esc(value)}" ${attrs}/></label>`;
    return `
      <form class="tk-service-form" data-service-form>
        <b data-provider></b>
        <div data-runtime-status></div>
        <div class="tk-grid">
          ${field("label", t("task.set.label"), c.label, 'maxlength="60"')}
          <label class="tk-field" data-secret ${c.auth === "none" ? 'style="display:none"' : ""}><span>${esc(t("task.ai.key"))}</span><input data-key type="password" autocomplete="off" placeholder="${esc(t(hasKey ? "task.ai.keyKept" : "task.ai.keyNew"))}"/></label>
        </div>
        <label class="tk-field"><span>${esc(pt("model"))}</span><input data-c="model" maxlength="120" autocomplete="off" spellcheck="false" value="${esc(c.model)}" required/></label>
        <label class="tk-field" data-results style="display:none"><span>${esc(t("task.set.model"))}</span><select data-select-model></select></label>
        <div class="tk-actions">
          <button type="button" class="ghost tk-btn" data-refresh>${esc(pt("refresh"))}</button>
          <button type="button" class="ghost tk-btn" data-favorite></button>
        </div>
        <small class="tk-hint" role="status" data-list-status></small>
        <div class="tk-actions" data-history></div>
        <details class="tk-more" ${!c.baseUrl ? "open" : ""}><summary>${esc(pt("advanced"))}</summary>
          ${field("baseUrl", t("task.ai.url"), c.baseUrl, 'placeholder="https://…/v1" required')}
          <small class="tk-hint" data-path></small>
          <div class="tk-grid">
            <label class="tk-field"><span>${esc(t("task.ai.api"))}</span><select data-c="api">${options([["chat", pt("chat")], ["anthropic", t("task.ai.api.anthropic")], ["responses", t("task.ai.api.responses")]], c.api)}</select></label>
            <label class="tk-field"><span>${esc(t("task.ai.auth"))}</span><select data-c="auth">${options(CONNECTION_AUTHS.map((a) => [a, t(`task.ai.auth.${a}`)]), c.auth)}</select></label>
            ${field("smallModel", t("task.ai.small"), c.smallModel ?? "", `placeholder="${esc(t("task.ai.smallHint"))}"`)}
            <label class="tk-field"><span>${esc(t("task.ai.effort"))}</span><select data-c="effort">${options([["", t("task.set.modelHint")], ...EFFORTS.map((e): [string, string] => [e, t(`task.ai.effort.${e}`)])], c.effort ?? "")}</select></label>
            ${field("contextTokens", t("task.ai.context"), String(c.contextTokens ?? ""), 'type="number" min="0"')}
            ${field("p.input", t("task.ai.price.input"), String(c.prices?.input ?? ""), 'type="number" min="0" step="any"')}
            ${field("p.cacheRead", t("task.ai.price.cache"), String(c.prices?.cacheRead ?? ""), 'type="number" min="0" step="any"')}
            ${field("p.output", t("task.ai.price.output"), String(c.prices?.output ?? ""), 'type="number" min="0" step="any"')}
            ${field("monthlyUsd", t("task.ai.limit"), String(c.monthlyUsd ?? ""), 'type="number" min="0" step="any"')}
          </div>
          <small class="tk-hint">${esc(pt("advancedPrice"))}</small>
        </details>
        <p class="tk-hint">${esc(t("task.ai.keyHint"))}</p>
        <label class="tk-check"><input type="checkbox" data-consent required/>${esc(pt("consent"))}</label>
        <small class="tk-hint">${esc(pt("limits"))}</small>
        ${resultsHtml(c)}
        <small class="tk-warn" role="alert" data-validation></small>
        ${note ? `<p role="alert" class="tk-warn" data-note>${esc(note)}</p>` : ""}
        <div class="tk-actions">
          <button type="submit" class="primary tk-btn" ${busy ? "disabled" : ""}>${esc(t(busy ? "task.ai.checking" : "task.ai.check"))}</button>
          <button type="button" class="ghost tk-btn" data-cancel>${esc(t("task.close"))}</button>
          ${state!.services[c.id] ? `<button type="button" class="danger tk-btn" data-remove>${esc(t("task.ai.remove"))}</button>` : ""}
        </div>
      </form>`;
  }
  function draw(): void {
    if (!state) return;
    host.innerHTML = `
      <p class="tk-hint">${esc(pt("hint"))}</p>
      ${state.settings.connections.map((c) => (edit?.id === c.id ? formHtml(edit) : rowHtml(c))).join("")}
      ${edit && !state.settings.connections.some((c) => c.id === edit!.id) ? formHtml(edit) : ""}
      ${edit ? "" : `<div class="tk-actions">${CONNECTION_PRESETS.map((p) => `<button type="button" class="ghost tk-btn" data-preset="${p.preset}">${icons.plus(12)} ${esc(p.label || t("task.ai.custom"))}</button>`).join("")}</div>`}`;
    const form = host.querySelector<HTMLFormElement>("form");
    if (form && edit) {
      models = edit.check?.models ?? [];
      updateModels(form);
      if (busy) form.querySelectorAll<HTMLInputElement>("input,select,button").forEach(el => el.disabled = true);
    }
  }

  /** What the form says now; numbers stay out when empty. */
  function read(form: HTMLElement): Connection {
    const v = (name: string): string => form.querySelector<HTMLInputElement>(`[data-c="${name}"]`)?.value.trim() ?? "";
    const n = (name: string): number | undefined => (v(name) === "" ? undefined : Number(v(name)));
    const [input, output] = [n("p.input"), n("p.output")];
    return {
      id: edit!.id,
      label: v("label"),
      api: v("api") as Connection["api"],
      baseUrl: v("baseUrl"),
      auth: v("auth") as Connection["auth"],
      model: v("model"),
      ...(v("smallModel") ? { smallModel: v("smallModel") } : {}),
      ...(v("effort") ? { effort: v("effort") as Connection["effort"] } : {}),
      ...(n("contextTokens") ? { contextTokens: n("contextTokens") } : {}),
      ...(input !== undefined && output !== undefined ? { prices: { input, cacheRead: n("p.cacheRead") ?? input, output } } : {}),
      ...(n("monthlyUsd") ? { monthlyUsd: n("monthlyUsd") } : {}),

    };
  }

  let models: string[] = [];
  let generation = 0;
  const input = (form: HTMLElement, name: string) => form.querySelector<HTMLInputElement>(`[data-c="${name}"]`)!;

  function history(c: Connection, kind: "favorite" | "recent", value?: string): string[] {
    const url = cleanBaseUrl(c.baseUrl, c.api);
    if (!url) return [];
    const storage = "drift.models." + kind + "." + c.api + "." + new URL(url).origin;
    try {
      let ids = modelIds(JSON.parse(localStorage.getItem(storage) ?? "[]"));
      if (value && MODEL_RE.test(value)) {
        const others = ids.filter(id => id !== value);
        ids = kind === "favorite" && ids.includes(value) ? others : [value, ...others].slice(0, kind === "favorite" ? 30 : 6);
        localStorage.setItem(storage, JSON.stringify(ids));
      }
      return ids;
    } catch {
      return [];
    }
  }

  function updateModels(form: HTMLElement) {
    const c = read(form);
    const provider = providerOf(c);
    const url = cleanBaseUrl(c.baseUrl, c.api);
    const name = CONNECTION_PRESETS.find(p => p.preset === provider)?.label || (url ? new URL(url).origin : pt("custom"));
    form.querySelector("[data-provider]")!.textContent = name + " · " + (c.api === "chat" ? pt("chat") : t("task.ai.api." + c.api));
    form.querySelector("[data-runtime-status]")!.dispatchEvent(new CustomEvent("drift:runtime", { bubbles: true, detail: c.api === "chat" ? "opencode" : c.api === "anthropic" ? "claude" : "codex" }));
    const path = { chat: "/chat/completions", anthropic: "/v1/messages", responses: "/responses" }[c.api];
    form.querySelector("[data-path]")!.textContent = pt("base") + " " + path;
    const results = models.filter(id => id.toLowerCase().includes(c.model.toLowerCase()));
    form.querySelector<HTMLElement>("[data-results]")!.style.display = results.length ? "" : "none";
    form.querySelector("[data-select-model]")!.innerHTML = options([["", pt("model")], ...results.map((id): [string, string] => [id, id])], "");
    const star = form.querySelector<HTMLButtonElement>("[data-favorite]")!;
    const active = history(c, "favorite").includes(c.model);
    star.disabled = !MODEL_RE.test(c.model) || !cleanBaseUrl(c.baseUrl, c.api);
    star.textContent = (active ? "★ " : "☆ ") + pt("favorite");
    star.setAttribute("aria-pressed", String(active));
    form.querySelector("[data-history]")!.innerHTML = (["favorite", "recent"] as const).map(kind => {
      const ids = history(c, kind);
      return ids.length ? `<div class="tk-actions"><small>${esc(pt(kind))}</small>${ids.map(id =>
        `<button type="button" class="ghost tk-btn" data-model="${esc(id)}">${esc(id)}</button>`).join("")}</div>` : "";
    }).join("");
  }

  async function refresh(form: HTMLFormElement) {
    const c = read(form);
    const url = cleanBaseUrl(c.baseUrl, c.api);
    const status = form.querySelector("[data-list-status]")!;
    if (!url) {
      status.textContent = t("task.ai.error.bad_address");
      form.querySelector("details")!.open = true;
      input(form, "baseUrl").focus();
      return;
    }
    const request = ++generation;
    status.textContent = pt("loading");
    const key = c.auth === "none" ? undefined : form.querySelector<HTMLInputElement>("[data-key]")!.value.trim() || undefined;
    const result = await api.listProviderModels({ ...c, baseUrl: url }, key).catch(() => ({ models: [], error: "network" }));
    if (generation !== request || !host.contains(form)) return;
    models = modelIds(result.models);
    status.textContent = result.error ? providerError(result.error) : models.length ? pt("count") + " · " + models.length : pt("empty");
    updateModels(form);
    if (models.length) input(form, "model").focus();
  }

  function add(value: unknown) {
    const preset = CONNECTION_PRESETS.find(p => p.preset === value);
    if (!preset || busy) return;
    const { preset: name, note: _note, ...c } = preset;
    edit = { ...c, id: name + "-" + Date.now().toString(36) };
    note = "";
    draw();
    host.querySelector<HTMLInputElement>('[data-c="label"]')?.focus();
  }

  document.addEventListener("drift:add-provider", e => {
    if (host.isConnected) add((e as CustomEvent<unknown>).detail);
  });

  host.addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLButtonElement>("button");
    if (!el || !state || busy) return;
    e.stopPropagation();
    const form = el.form;
    if (form && el.hasAttribute("data-refresh")) return void refresh(form);
    if (form && el.hasAttribute("data-favorite")) {
      const c = read(form);
      history(c, "favorite", c.model);
      return updateModels(form);
    }
    if (form && el.dataset.model) return choose(form, el.dataset.model);
    const id = el.closest<HTMLElement>("[data-service]")?.dataset.service;
    if (el.dataset.preset) return add(el.dataset.preset);
    if (el.matches("[data-edit]")) edit = state.settings.connections.find((c) => c.id === id) ?? null;
    else if (el.matches("[data-cancel]")) edit = null;
    else if (el.matches("[data-remove]") && edit) {
      if (!window.confirm(pt("remove"))) return;
      busy = true;
      void api.removeConnection(edit.id).then((r) => {
        busy = false;
        edit = null;
        state = r;
        draw();
        onSaved(r);
      }).catch(() => {
        busy = false;
        note = t("task.ai.error.not_saved");
        draw();
      });
      return;
    } else return;
    note = "";
    draw();
  });
  function choose(form: HTMLFormElement, id: string) {
    const field = input(form, "model");
    field.value = id;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.focus();
  }

  host.addEventListener("input", e => {
    const el = e.target as HTMLInputElement;
    const form = el.form;
    if (!form || !edit || el.matches("[data-consent]")) return;
    form.querySelector<HTMLInputElement>("[data-consent]")!.checked = false;
    form.querySelector("[data-validation]")!.textContent = "";
    form.querySelector("[data-note]")?.remove();
    if (el.matches('[data-key],[data-c="baseUrl"],[data-c="api"],[data-c="auth"],[data-c="model"]')) {
      form.querySelector("[data-verified]")?.remove();
    }
    if (el.matches('[data-key],[data-c="baseUrl"],[data-c="api"],[data-c="auth"]')) {
      generation++;
      models = [];
      form.querySelector("[data-list-status]")!.textContent = "";
    }
    if (el.matches('[data-c="model"],[data-c="baseUrl"]')) updateModels(form);
  });

  host.addEventListener("change", e => {
    e.stopPropagation();
    const el = e.target as HTMLInputElement;
    const form = el.form;
    if (!form || !edit) return;
    if (el.matches("[data-select-model]") && el.value) return choose(form, el.value);
    if (el.matches('[data-c="api"]')) {
      const url = input(form, "baseUrl");
      const provider = providerOf({ baseUrl: url.value.trim(), api: edit.api });
      const next = el.value as ConnectionApi;
      url.value = providerUrls[provider][next] ?? url.value;
      if (edit.api === "anthropic") input(form, "model").value = input(form, "model").value.replace(/\[1m\]$/, "");
      edit = read(form);
      input(form, "baseUrl").focus();
    }
    if (el.matches('[data-c="auth"]')) {
      form.querySelector<HTMLElement>("[data-secret]")!.style.display = el.value === "none" ? "none" : "";
      form.querySelector<HTMLInputElement>("[data-key]")!.value = "";
    }
    if (el.matches('[data-c="auth"],[data-c="api"]')) updateModels(form);
  });
  host.addEventListener("submit", (e) => {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    if (!edit || busy || !form.reportValidity()) return;
    const c = read(form);
    const validation = form.querySelector("[data-validation]")!;
    if (!MODEL_RE.test(c.model)) {
      validation.textContent = pt("invalid");
      input(form, "model").focus();
      return;
    }
    if (!c.prices && (c.monthlyUsd || ["p.input", "p.output", "p.cacheRead"].some(k => input(form, k).value))) {
      validation.textContent = pt("prices");
      form.querySelector("details")!.open = true;
      return;
    }
    edit = c;
    const key = c.auth === "none" ? undefined : form.querySelector<HTMLInputElement>("[data-key]")!.value.trim();
    const { id } = edit;
    busy = true;
    note = "";
    draw();
    void api.saveConnection(edit, key || undefined).catch(() => ({ error: "not_saved" as const })).then((r) => {
      busy = false;
      if ("error" in r) note = t(`task.ai.error.${r.error}`);
      else {
        state = r;
        const st = r.services[id]?.state;
        // Closed, removed, or another one opened meanwhile.
        const open = edit?.id === id;
        if (open) edit = st === "ready" ? null : (r.settings.connections.find((c) => c.id === id) ?? null);
        if (!open || !st) note = "";
        else if (edit) note = [t(`task.ai.state.${st}`), edit.check?.error && providerError(edit.check.error)].filter(Boolean).join(" · ");
        else {
          history(c, "recent", c.model);
          showToast(pt("passed"), "ok", { ms: 2500 });
        }
      }
      draw();
      if (!("error" in r)) onSaved(r);
    });
  });

  return {
    show(s: State): void {
      state = s;
      // A half-filled form stays as it is.
      if (!busy && (!edit || !host.querySelector("form"))) draw();
    },
  };
}
