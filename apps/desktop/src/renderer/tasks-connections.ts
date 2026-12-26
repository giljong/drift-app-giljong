/** Settings › AI team › connected services: address, key, model, and what the service proved it can do. */
import type { TasksBridge } from "../../electron/preload";
import type { ServiceInfo } from "../../electron/tasks/service";
import { CONNECTION_AUTHS, CONNECTION_PRESETS, connectionState, EFFORTS, paysPerCall, type Connection } from "../shared/connections.js";
import type { TaskSettings } from "../shared/task-core.js";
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

  function rowHtml(c: Connection): string {
    const info = state!.services[c.id];
    const st = info?.state ?? connectionState(c, false);
    const can = c.check ? (["tools", "stream", "images"] as const).map((k) => `<span class="${c.check![k] ? "tk-ok" : "tk-rest"}">${esc(t(`task.ai.can.${k}`))} ${c.check![k] === null ? "–" : c.check![k] ? "✓" : "✕"}</span>`).join("") : "";
    const use = info?.use;
    return `
      <div class="tk-service" data-service="${esc(c.id)}">
        <div class="tk-service-main">
          <b>${esc(c.label)}</b><span class="tk-pill ${st === "ready" ? "tk-ok" : "tk-need"}">${esc(t(`task.ai.state.${st}`))}</span>
          <small>${esc([c.model, new URL(c.baseUrl).host].filter(Boolean).join(" · "))}</small>
          ${can ? `<small class="tk-can">${can}</small>` : ""}
          ${c.check?.error ? `<small class="tk-warn">${esc(c.check.error)}</small>` : ""}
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
        <div class="tk-grid">
          ${field("label", t("task.set.label"), c.label, 'maxlength="60"')}
          <label class="tk-field"><span>${esc(t("task.ai.api"))}</span><select data-c="api">${options([["anthropic", t("task.ai.api.anthropic")], ["responses", t("task.ai.api.responses")]], c.api)}</select></label>
        </div>
        ${field("baseUrl", t("task.ai.url"), c.baseUrl, 'placeholder="https://" required')}
        <div class="tk-grid">
          <label class="tk-field"><span>${esc(t("task.ai.auth"))}</span><select data-c="auth">${options(CONNECTION_AUTHS.map((a) => [a, t(`task.ai.auth.${a}`)]), c.auth)}</select></label>
          ${c.auth === "none" ? "" : `<label class="tk-field"><span>${esc(t("task.ai.key"))}</span><input data-key type="password" autocomplete="off" placeholder="${esc(t(hasKey ? "task.ai.keyKept" : "task.ai.keyNew"))}"/></label>`}
          <label class="tk-field"><span>${esc(t("task.set.model"))}</span><input data-c="model" list="tk-models" spellcheck="false" value="${esc(c.model)}" required/></label>
          ${field("smallModel", t("task.ai.small"), c.smallModel ?? "", `placeholder="${esc(t("task.ai.smallHint"))}"`)}
        </div>
        <datalist id="tk-models">${(c.check?.models ?? []).map((m) => `<option value="${esc(m)}"></option>`).join("")}</datalist>
        <details class="tk-more"><summary>${esc(t("task.ai.more"))}</summary>
          <div class="tk-grid">
            <label class="tk-field"><span>${esc(t("task.ai.effort"))}</span><select data-c="effort">${options([["", t("task.set.modelHint")], ...EFFORTS.map((e): [string, string] => [e, t(`task.ai.effort.${e}`)])], c.effort ?? "")}</select></label>
            ${field("contextTokens", t("task.ai.context"), String(c.contextTokens ?? ""), 'type="number" min="0"')}
            ${field("p.input", t("task.ai.price.input"), String(c.prices?.input ?? ""), 'type="number" min="0" step="any"')}
            ${field("p.cacheRead", t("task.ai.price.cache"), String(c.prices?.cacheRead ?? ""), 'type="number" min="0" step="any"')}
            ${field("p.output", t("task.ai.price.output"), String(c.prices?.output ?? ""), 'type="number" min="0" step="any"')}
            ${field("monthlyUsd", t("task.ai.limit"), String(c.monthlyUsd ?? ""), 'type="number" min="0" step="any"')}
          </div>
        </details>
        <p class="tk-hint">${esc(costHint(c))}${esc(t("task.ai.keyHint"))}</p>
        ${note ? `<p class="tk-warn">${esc(note)}</p>` : ""}
        <div class="tk-actions">
          <button type="submit" class="primary tk-btn" ${busy ? "disabled" : ""}>${esc(t(busy ? "task.ai.checking" : "task.ai.check"))}</button>
          <button type="button" class="ghost tk-btn" data-cancel>${esc(t("task.close"))}</button>
          ${state!.services[c.id] ? `<button type="button" class="danger tk-btn" data-remove>${esc(t("task.ai.remove"))}</button>` : ""}
        </div>
      </form>`;
  }
  const costHint = (c: Connection): string => {
    try {
      return `${t(paysPerCall(c) ? "task.ai.paid" : "task.ai.local")} `;
    } catch {
      return "";
    }
  };

  function draw(): void {
    if (!state) return;
    host.innerHTML = `
      <p class="tk-hint">${esc(t("task.ai.hint"))}</p>
      ${state.settings.connections.map((c) => (edit?.id === c.id ? formHtml(edit) : rowHtml(c))).join("")}
      ${edit && !state.settings.connections.some((c) => c.id === edit!.id) ? formHtml(edit) : ""}
      ${edit ? "" : `<div class="tk-actions">${CONNECTION_PRESETS.map((p) => `<button type="button" class="ghost tk-btn" data-preset="${p.preset}">${icons.plus(12)} ${esc(p.label || t("task.ai.custom"))}</button>`).join("")}</div>`}`;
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
      ...(edit!.check ? { check: edit!.check } : {}),
    };
  }

  host.addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("button");
    if (!el || !state) return;
    const id = el.closest<HTMLElement>("[data-service]")?.dataset.service;
    if (el.dataset.preset) {
      const { preset: _p, note: _n, ...c } = CONNECTION_PRESETS.find((p) => p.preset === el.dataset.preset)!;
      edit = { ...c, id: `${el.dataset.preset}-${Date.now().toString(36)}` };
    } else if (el.matches("[data-edit]")) edit = state.settings.connections.find((c) => c.id === id) ?? null;
    else if (el.matches("[data-cancel]")) edit = null;
    else if (el.matches("[data-remove]") && edit) {
      void api.removeConnection(edit.id).then((r) => {
        edit = null;
        state = r;
        draw();
        onSaved(r);
      }).catch(() => {
        note = t("task.ai.error.not_saved");
        draw();
      });
      return;
    } else return;
    note = "";
    draw();
  });
  host.addEventListener("change", (e) => {
    const el = e.target as HTMLElement;
    e.stopPropagation();
    // The key field depends on it.
    if (edit && el.matches('[data-c="auth"]')) {
      edit = read(host.querySelector("[data-service-form]")!);
      draw();
    }
  });
  host.addEventListener("submit", (e) => {
    const form = (e.target as HTMLElement).closest<HTMLElement>("[data-service-form]");
    if (!form || busy) return;
    e.preventDefault();
    edit = read(form);
    const key = form.querySelector<HTMLInputElement>("[data-key]")?.value.trim();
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
        else if (edit) note = [t(`task.ai.state.${st}`), edit.check?.error].filter(Boolean).join(" · ");
        else showToast(t("task.ai.ready"), "ok", { ms: 2500 });
      }
      draw();
      if (!("error" in r)) onSaved(r);
    });
  });

  return {
    show(s: State): void {
      state = s;
      // A half-filled form stays as it is.
      if (!busy && !edit) draw();
    },
  };
}
