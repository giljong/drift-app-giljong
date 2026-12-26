import { maskSecrets } from "../src/shared/task-handoff";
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

describe("secrets that are easy to miss", () => {
  it("one long word takes no time", () => {
    const at = performance.now();
    for (let i = 0; i < 5; i++) maskCommand(`echo ${"x".repeat(18_000 + i)}`);
    expect(performance.now() - at).toBeLessThan(500);
  });
  it.each([
    ["DB_PASSWORD=${UNSET:-QAOnly-7X98} tool", "DB_PASSWORD=${UNSET:-[hidden]} tool"],
    ["DB_PASSWORD=${UNSET} tool", "DB_PASSWORD=${UNSET} tool"],
    ["DB_PASSWORD=$A-real1234 tool", "DB_PASSWORD=[hidden] tool"],
    [`curl -d '{"password":"xy abcd"}' https://x.test`, `curl -d '{"password":"[hidden]"}' https://x.test`],
    [`curl -d '{"password":"xy \\"q r","a":1}' https://x.test`, `curl -d '{"password":"[hidden]","a":1}' https://x.test`],
    [`curl -H"Authorization: Bearer Zx8877" https://x.test`, `curl -H"Authorization: Bearer [hidden]" https://x.test`],
    [`curl --header="Authorization: Bearer a1b2c3" https://x.test`, `curl --header="Authorization: Bearer [hidden]" https://x.test`],
    ["openssl enc -k foo726", "openssl enc -k [hidden]"],
    ["PASSWORD=1234 tool", "PASSWORD=[hidden] tool"],
    [`git -c http.extraHeader="Authorization: Basic VXNlcjph" fetch`, `git -c http.extraHeader="Authorization: Basic [hidden]" fetch`],
    [`node -e "fetch(u,{headers:{Authorization:'Bearer QATEST998'}})"`, `node -e "fetch(u,{headers:{Authorization:'Bearer [hidden]'}})"`],
    [`tool --config '{"Authorization":"Basic QAonly_17"}'`, `tool --config '{"Authorization":"Basic [hidden]"}'`],
    ["DB_PASSWORD=${PASSWORD:-sep qA1_7x} tool", "DB_PASSWORD=${PASSWORD:-[hidden]} tool"],
    [`curl --header="X-API-Key: \${API_KEY}" host`, `curl --header="X-API-Key: \${API_KEY}" host`],
    [`curl -H "Authorization: Basic \${AUTH:-QA1_7x}" host`, `curl -H "Authorization: Basic [hidden]" host`],
    [`git -c http.extraHeader="Cookie: theme=light; session=QAPrivate42" fetch`, `git -c http.extraHeader="Cookie: [hidden]" fetch`],
    [`git -c http.extraHeader="Authorization: Bearer \${PART:-aa}QASuffix42" fetch`, `git -c http.extraHeader="Authorization: Bearer [hidden]" fetch`],
    [`tool --config '{"Authorization":"Basic \${P:-aa}QASuffix42","port":1}'`, `tool --config '{"Authorization":"Basic [hidden]","port":1}'`],
    ['echo "Check authorization, then refresh cookie, then save."', 'echo "Check authorization, then refresh cookie, then save."'],
    ["node -e 'const {cookie, currentProject} = options; f({authorization: false, cookie: req.cookie})'", "node -e 'const {cookie, currentProject} = options; f({authorization: false, cookie: req.cookie})'"],
    [`curl https://${"u".repeat(201)}:QALong74@x.test/`, `curl https://${"u".repeat(201)}:[hidden]@x.test/`],
    ["PASSWORD=${ABC:?설정 필요} run", "PASSWORD=${ABC:?설정 필요} run"],
    ["echo http://localhost:3000?to=a@b.test", "echo http://localhost:3000?to=a@b.test"],
    ["PWD=/tmp/Project-One run", "PWD=/tmp/Project-One run"],
    ["curl https://u:p4ss@x.test/", "curl https://u:[hidden]@x.test/"],
  ])("%s", (from, to) => {
    expect(maskCommand(from)).toBe(to);
    expect(maskCommand(to)).toBe(to);
    // Read once more on its way to the phone, it stays as it is.
    expect(maskSecrets(to)).toBe(to);
  });
  it("hides every line of a YAML block, and stops where it ends", () => {
    expect(maskSecrets("a: 1\npassword: |\n  QAonly_1234\n  more\nport: 3000")).toBe("a: 1\npassword: [hidden]\n  [hidden]\n  [hidden]\nport: 3000");
    // An indented line of a settings file, a line of a change, and a cookie with a name in brackets.
    for (const s of ["headers:\n  Authorization: Fake9876", "+    Authorization: Fake9876", "Cookie: user[session]=Fake9876", "Set-Cookie: user[session]=Fake9876; HttpOnly"]) expect(maskSecrets(s)).not.toContain("Fake9876");
    expect(maskSecrets("a:\n  X-Auth: VeryLongFakeKeyExample\n  Authorization: 1234567890")).toBe("a:\n  X-Auth: [hidden]\n  Authorization: [hidden]");
    for (const v of ["Fake9876abc123 # staging", "Fake98", "Fake9876.abc.x9"]) expect(maskSecrets(`headers:\n  X-Auth: ${v}`)).not.toContain("Fake98");
    expect(maskSecrets("-  Authorization: oauth2.accessToken,\n+  Authorization: oauth2.refreshToken")).not.toContain("hidden");
    expect(maskSecrets("const h = {\n  Authorization: tokenOf(user2),\n  Cookie: jar,\n};")).toBe("const h = {\n  Authorization: tokenOf(user2),\n  Cookie: jar,\n};");
    expect(maskSecrets("password: |- # note\n  QA1_7x\nport: 3500")).toBe("password: [hidden] # note\n  [hidden]\nport: 3500");
    for (const v of ["${PREFIX:?설정필수}QASuffix42", "${PREFIX:-demo}_QASuffix42", "${PREFIX:-abc}${TAIL:-QASuffix42}", "${P:-${B:-${C:-하나 둘}}}", '${P:-a b}"QASuffix42"', "${P:-cut off QA"])
      expect(maskSecrets(`DB_PASSWORD=${v}\nPORT=1`)).toBe("DB_PASSWORD=[hidden]\nPORT=1");
    expect(maskSecrets("Cookie: theme=light; session=QAPrivate42\nCookie: 설명을 읽는다")).toBe("Cookie: [hidden]\nCookie: 설명을 읽는다");
    expect(maskSecrets("- password: |\n    QA1_7x\n  port: 4000")).toBe("- password: [hidden]\n    [hidden]\n  port: 4000");
    expect(maskSecrets("-password: |\n-  QA1_7x\n+port: 1")).not.toContain("QA1");
    expect(maskSecrets("DB_PASSWORD=${PASSWORD:-sep qA1_7x}\nPORT=1")).toBe("DB_PASSWORD=[hidden]\nPORT=1");
    expect(maskSecrets("+ password: |\n+   QAonly_1234\n+ port: 3000")).not.toContain("QAonly");
  });
});

describe("what an independent review still found", () => {
  const X = "Fake9876";
  it.each([
    "git -c http.extraHeader=Authorization:Fake9876 fetch",
    "git -c http.extraHeader=X-Auth:Fake9876 fetch",
    'Cookie: theme=light; sid="Fake9876"',
    'Set-Cookie: sid="Fake9876"; Path=/; HttpOnly',
    'Authorization: Digest username="bob", response="Fake9876"',
    'DB_PASSWORD=${P:-foo}"!Fake9876"',
    'DB_PASSWORD=${P:-foo}"x Fake9876"',
    'DB_PASSWORD=${P:-"a} Fake9876"} tool',
    `Authorization: Bearer ${"x".repeat(7993)}Fake9876`,
    `Cookie: a=${"x".repeat(2700)}; b=${"y".repeat(2700)}; c=${"z".repeat(2700)}; sid=Fake9876`,
    "curl https://user:1234,Fake9876@x.test/",
  ])("hides it in %.60s", (s) => {
    expect(maskCommand(s)).not.toContain(X);
    if (!s.startsWith("git")) expect(maskSecrets(s)).not.toContain(X);
  });
  it("hides two that overlap to the end of both", () => {
    expect(maskSecrets("Cookie: redirect=https://u:abc)Fake9876@host/")).not.toContain(X);
  });
  it("remembers the value of a single cookie for what is printed later", () => {
    const known = new KnownSecrets();
    known.learn('curl -H "Cookie: sid=Fake9876" host');
    expect(known.hide("result: Fake9876")).toBe("result: [hidden]");
  });
  it("leaves the rest of the command to be judged", () => {
    expect(maskCommand('echo "PASSWORD=${A:-x}" && echo "b" && rm -rf build')).toContain('rm -rf build');
    expect(maskCommand('DB_PASSWORD=${P:-"a} b"} tool --run')).toContain("tool --run");
  });
  it("takes no longer than the text is long", () => {
    const at = performance.now();
    maskSecrets(`PASSWORD=${"a${A}".repeat(32_000)}`);
    maskSecrets("Cookie: ".repeat(20_000));
    expect(performance.now() - at).toBeLessThan(600);
  });
});

describe("the same secret, written another way", () => {
  it.each([
    String.raw`git -c http.extraHeader=Authorization:\ Bearer\ Fake9876 fetch`,
    "Authorization:Fake9876",
    'Cookie: theme=light ; sid="Fake9876"',
    'Set-Cookie: sid = "Fake9876"; HttpOnly',
    'Authorization: Digest username="bob", response = "Fake9876"',
    `echo "It's ready" && DB_PASSWORD=\${P:-foo}'Fake9876' tool`,
    `X=a'b c' DB_PASSWORD=\${P:-f}'Fake9876'`,
    'DB_PASSWORD=${P:-foo}-"Fake9876" tool',
    String.raw`curl -H "Cookie: sid=\"Fake9876\"" host`,
    String.raw`curl -H Cookie:\ a=b\;\ sid=\"Fake9876\" host`,
    "curl https://jane.doe:Fake9876@x.test/",
    String.raw`git -c http.extraHeader=Authorization:\ Fake9876 fetch`,
    'curl -H "Authorization:Fake9876" host',
    "Cookie: sid= Fake9876",
    "Set-Cookie: sid= Fake9876; HttpOnly",
    'curl -H "Cookie: theme=light; user[session]=Fake9876" host',
    'curl -H "Cookie: theme=light; session%5Bid%5D=Fake9876" host',
    `curl -H 'Authorization: Digest username="bob", Response="Fake9876"' host`,
  ])("%s", (command) => {
    const known = new KnownSecrets();
    known.learn(command);
    expect(maskCommand(command)).not.toContain("9876");
    expect(maskSecrets(command)).not.toContain("9876");
    expect(known.hide("result: Fake9876")).toBe("result: [hidden]");
  });
  it("hides a password that begins like a port", () => {
    for (const mask of [maskCommand, maskSecrets]) expect(mask("curl https://jane.doe:1234,Fake9876@x.test/")).toBe("curl https://jane.doe:[hidden]@x.test/");
  });
  it.each(["API key: FakeValue123", "**password**: FakeValue123", "**Password:** FakeValue123", "비밀번호: FakeValue123", "API 키는 아래와 같음\nAPI 키: FakeValue123", "`token`: FakeValue123"])("hides it in the words of an AI: %s", (s) => { expect(maskSecrets(s)).not.toContain("FakeValue123"); });
  it("leaves words around it alone", () => {
    for (const s of ["see http://example.com:3000, mail me@x.com", "Authorization: required for this", "echo 'DB_PASSWORD=[hidden]' && echo 'ok fine'", "비밀번호: 없음", "**API key:** none", "토큰: 12,345"]) expect(maskSecrets(s)).toBe(s);
  });
});
