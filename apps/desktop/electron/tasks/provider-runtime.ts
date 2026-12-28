import path from "node:path";
import type { Connection } from "../../src/shared/connections";

/** OpenCode 1.x inline provider. Only the local relay knows the upstream credential. */
export function managedOpenCode(c: Connection, override: string | undefined, home: string, relay: string) {
  const id = override || c.model;
  if (c.api !== "chat" || !/^[\w.:\-\[\]/@]{1,120}$/.test(id) || !/^http:\/\/127\.0\.0\.1:\d+\/ai\/[\w-]+$/.test(relay)) {
    throw new Error("Invalid OpenCode connection");
  }
  const model = "drift/" + id;
  return {
    model,
    env: {
      XDG_CONFIG_HOME: path.join(home, "config"),
      XDG_DATA_HOME: path.join(home, "data"),
      XDG_STATE_HOME: path.join(home, "state"),
      XDG_CACHE_HOME: path.join(home, "cache"),
      OPENCODE_DISABLE_PROJECT_CONFIG: "true",
      OPENCODE_DISABLE_CLAUDE_CODE: "true",
      OPENCODE_CONFIG_CONTENT: JSON.stringify({
        model, small_model: model, enabled_providers: ["drift"], share: "disabled",
        provider: { drift: {
          npm: "@ai-sdk/openai-compatible", name: "Drift",
          options: { baseURL: relay, apiKey: "local-relay" },
          models: { [id]: { name: id } },
        } },
      }),
    },
  };
}

export function isolatedEnvironment(env: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter(([key]) =>
    !/^(?:OPENCODE_|ANTHROPIC_|CLAUDE_|CODEX_|OPENAI_|OPENROUTER_|DEEPSEEK_|OLLAMA_|GEMINI_|GOOGLE_API_KEY|.*_API_KEY$)/i.test(key)));
}
