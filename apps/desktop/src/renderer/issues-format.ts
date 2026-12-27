/** Words for issues of other services, for the window and the phone alike. Without a page. */
import { SERVICE_CAN, type Issue, type IssuesView } from "../shared/issues.js";
import { t } from "./i18n.js";

export function errorText(code: string, detail = ""): string {
  if (code === "denied" && detail === "transition") return t("ext.needsTransition");
  const known = t(`ext.err.${code}`, { name: detail });
  const said = known === `ext.err.${code}` ? code : known;
  return detail && !["moved", "other_account"].includes(code) ? `${said} (${detail})` : said;
}

const nameOf = (c?: IssuesView["connections"][number]): string => [c?.account.name, c?.space?.name].filter(Boolean).join(" · ");
/** Who has it, or who wrote it. Nobody is in charge of a message or a page. */
export const whoOfIssue = (x: Issue, own = false): string => x.from ?? (SERVICE_CAN[x.service].states === "none" || own ? "" : x.people.map((p) => p.name).join(", ") || t("ext.nobody"));

/** Which of the user's accounts an issue is read and written with. "" when there is only one it can be. */
export function accountOf(v: IssuesView | null, x: Pick<Issue, "service" | "site" | "connectionId">): string {
  const all = v?.connections.filter((c) => c.service === x.service && c.site === x.site) ?? [];
  return all.length > 1 ? nameOf(all.find((c) => c.id === x.connectionId)) : "";
}
