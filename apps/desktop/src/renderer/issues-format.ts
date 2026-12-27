/** Words for issues of other services, for the window and the phone alike. Without a page. */
import { t } from "./i18n.js";

export function errorText(code: string, detail = ""): string {
  if (code === "denied" && detail === "transition") return t("ext.needsTransition");
  const known = t(`ext.err.${code}`, { name: detail });
  const said = known === `ext.err.${code}` ? code : known;
  return detail && !["moved", "other_account"].includes(code) ? `${said} (${detail})` : said;
}
