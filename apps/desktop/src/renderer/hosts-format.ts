/** Words for what a connection to another computer says. */
import { t } from "./i18n.js";

/** `code`: of the connection, the installer or the transfer. */
export function hostError(code: string, more: { detail?: string } = {}): string {
  const key = `hosts.err.${code}`;
  const said = t(key, { detail: more.detail ?? "" });
  if (said !== key) return said;
  const name = /^name_/.test(code) ? t("hosts.err.name") : "";
  return name || t("hosts.err.failed");
}
export const bytes = (n: number): string => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : n >= 1024 ** 2 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
