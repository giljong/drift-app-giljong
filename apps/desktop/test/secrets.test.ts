import { describe, expect, it } from "vitest";
import { KnownSecrets, maskCommand, maskData } from "../src/shared/secrets";

describe("secrets in a command, by where they stand", () => {
  it.each([
    ["app login --password abcd", "app login --password [hidden]"],
    ["app --password=abcd run", "app --password=[hidden] run"],
    ["app login --password 'two words' --user me", "app login --password '[hidden]' --user me"],
    ["mysql -u root -phunter -P 3306 shop", "mysql -u root -p[hidden] -P 3306 shop"],
    ["curl -u me:abcd https://a.b/x", "curl -u me:[hidden] https://a.b/x"],
    ['curl -H "Authorization: Bearer abc" https://a.b', 'curl -H "Authorization: Bearer [hidden]" https://a.b'],
    ['curl -H "X-Api-Key: 42abc" -H "Accept: text/html" https://a.b', 'curl -H "X-Api-Key: [hidden]" -H "Accept: text/html" https://a.b'],
    ["psql postgres://me:abcd@db:5432/shop", "psql postgres://me:[hidden]@db:5432/shop"],
    ["DB_PASS=x API_KEY=abcd node server.js", "DB_PASS=x API_KEY=[hidden] node server.js"],
    ["export GITHUB_TOKEN=abcd && npm test", "export GITHUB_TOKEN=[hidden] && npm test"],
    ["docker run -e DB_PASSWORD=abcd -p 8080:80 web", "docker run -e DB_PASSWORD=[hidden] -p 8080:80 web"],
    ["docker login -u me -p abcd", "docker login -u me -p [hidden]"],
    ["echo abcd | docker login -u me --password-stdin", "echo [hidden] | docker login -u me --password-stdin"],
    ["ssh host \"mysql -phunter -e 'select 1'\"", "ssh host \"mysql -p[hidden] -e 'select 1'\""],
    ["bash -c 'app --token abcd; ls'", "bash -c 'app --token [hidden]; ls'"],
    ["curl 'https://a.b/x?page=2&api_key=abcd'", "curl 'https://a.b/x?page=2&api_key=[hidden]'"],
    ["curl -d '{\"password\":\"abcd\",\"name\":\"me\"}' https://a.b", "curl -d '{\"password\":\"[hidden]\",\"name\":\"me\"}' https://a.b"],
    ["sshpass -p abcd ssh me@host", "sshpass -p [hidden] ssh me@host"],
    ["openssl enc -aes-256-cbc -pass pass:abcd -in a", "openssl enc -aes-256-cbc -pass pass:[hidden] -in a"],
  ])("%s", (raw, shown) => expect(maskCommand(raw)).toBe(shown));

  it.each([
    "llm --max-tokens 9000 --token-limit 200",
    "app --password-file ./pw.txt --password-stdin",
    "app --password $DB_PASSWORD --token \"$(cat t)\"",
    "docker run -p 8080:80 -e NODE_ENV=production web",
    "npm run build -- --mode production && git log --author=me",
    "mkdir -p src/token && cp a.ts src/token/b.ts",
    "grep -rn \"password\" src --include=*.ts",
    "PASSWORD_MIN_LENGTH=8 TOKEN_TTL=3600 npm test",
    "psql -h localhost -p 5432 -U me shop",
    "ssh -p 2222 me@host uptime",
    "git commit -m \"fix: password form\"",
    "PRIMARY_KEY=id CACHE_KEY=v2 node a.js",
  ])("leaves %s", (raw) => expect(maskCommand(raw)).toBe(raw));

  it("takes a long command in no time", () => {
    const at = performance.now();
    maskCommand(`node -e "${"a=b ".repeat(4_000)}"`);
    maskCommand("x".repeat(300_000));
    expect(performance.now() - at).toBeLessThan(1_000);
  });
});

describe("secrets in data and in what follows", () => {
  it("hides by name, also of a header in a list, and leaves ordinary settings apart", () => {
    expect(maskData({ headers: [{ name: "Authorization", value: "abcd" }, { name: "Accept", value: "json" }], env: { API_KEY: "abcd", PORT: "80" }, maxTokens: 9000, password: "abcd", command: "app --token abcd" }))
      .toEqual({ headers: [{ name: "Authorization", value: "[hidden]" }, { name: "Accept", value: "json" }], env: { API_KEY: "[hidden]", PORT: "80" }, maxTokens: 9000, password: "[hidden]", command: "app --token [hidden]" });
  });
  it("hides a value again where a program prints it, but no everyday word", () => {
    const k = new KnownSecrets();
    k.learn("app --password hunter22 --token main");
    expect(k.hide("signed in with hunter22 on main")).toBe("signed in with [hidden] on main");
  });
});

describe("a session's record", () => {
  it("hides what a command was given, there and where it is printed again", async () => {
    const { createStepReader } = await import("../electron/tasks/steps");
    const r = createStepReader(false);
    r.push([
      { type: "assistant", message: { content: [{ type: "tool_use", id: "1", name: "Bash", input: { command: "app login --password hunter22 && app -p 80" } }] } },
      { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "1", content: "welcome, hunter22" }] } },
      { type: "assistant", message: { content: [{ type: "text", text: "I signed in with hunter22." }] } },
    ]);
    expect(JSON.stringify(r.steps())).not.toContain("hunter22");
    expect(r.steps()[0]!.text).toBe("app login --password [hidden] && app -p 80");
  });
});
