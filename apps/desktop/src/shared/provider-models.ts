import { MODEL_RE } from "./connections";

export type ProviderModels = { models: string[]; error?: string };

export function modelIds(values: unknown, key = ""): string[] {
  if (!Array.isArray(values)) return [];
  return [...new Set(values.filter((id): id is string =>
    typeof id === "string" && MODEL_RE.test(id) && (!key || !id.includes(key))
  ))];
}

export function statusError(status: number): string {
  if (status === 401 || status === 403) return "auth";
  if (status === 402) return "billing";
  if (status === 429) return "rate";
  if (status >= 300 && status < 400) return "redirect";
  return "HTTP " + status;
}

type Part = { content?: unknown; tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }> };
type Choice = { delta?: Part; message?: Part };

/** Only count actual assistant text and complete tool arguments, never echoed prompts or reasoning. */
export function chatResult(events: Record<string, unknown>[]) {
  let text = "";
  const calls = new Map<number, { id: string; name: string; args: string }>();
  for (const event of events) {
    const choice = (event.choices as Choice[] | undefined)?.[0];
    const part = choice?.delta ?? choice?.message;
    if (typeof part?.content === "string") text += part.content;
    if (!Array.isArray(part?.tool_calls)) continue;
    for (const [i, call] of part.tool_calls.entries()) {
      const index = call.index ?? i;
      const acc = calls.get(index) ?? { id: "", name: "", args: "" };
      acc.id ||= call.id ?? "";
      acc.name += call.function?.name ?? "";
      acc.args += call.function?.arguments ?? "";
      calls.set(index, acc);
    }
  }
  const tool = [...calls.values()].some(({ id, name, args }) => {
    try {
      const city = (JSON.parse(args) as { city?: unknown }).city;
      return !!id && name === "get_weather" && typeof city === "string" && !!city.trim();
    } catch {
      return false;
    }
  });
  return { text, tool };
}
