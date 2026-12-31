const { app, BrowserWindow } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");
const { fileURLToPath } = require("node:url");
const out = process.env.UI_OUTPUT;
const log = text => fs.appendFileSync(path.join(out, "console.log"), text + "\n");
log("시작");
app.disableHardwareAcceleration();
function fail(error) { log(error.stack); console.error(error); app.exit(1); }
process.on("uncaughtException", fail);

async function run() {
  log("준비");
  assert.ok(path.isAbsolute(out));
  const dist = path.resolve("dist");
  assert.equal(path.resolve(app.getPath("userData")), path.resolve("profile"));
  const win = new BrowserWindow({ show: false, width: 1280, height: 840, useContentSize: true,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const page = win.webContents;
  page.on("cursor-changed", (_event, type) => log("cursor " + type));
  page.on("render-process-gone", (_event, info) => fail(new Error(JSON.stringify(info))));
  log("창 생성");
  page.setWindowOpenHandler(() => ({ action: "deny" }));
  page.on("will-navigate", event => event.preventDefault());
  page.session.setPermissionRequestHandler((_wc, _permission, reply) => reply(false));
  page.session.webRequest.onBeforeRequest(({ url }, reply) => {
    let allowed = url.startsWith("data:") || url.startsWith("blob:");
    if (url.startsWith("file:")) {
      const relative = path.relative(dist, fileURLToPath(url));
      allowed = !relative.startsWith("..") && !path.isAbsolute(relative);
    }
    reply({ cancel: !allowed });
  });
  const errors = [];
  page.on("console-message", details => {
    log(details.level + " " + details.message);
    if (details.level === "error") errors.push(details.message);
  });
  page.debugger.attach();
  const send = (method, params) => page.debugger.sendCommand(method, params);
  page.debugger.on("message", (_e, method, params) => {
    if (method === "Runtime.exceptionThrown") {
      const message = params.exceptionDetails.exception?.description || params.exceptionDetails.text;
      log(message);
      errors.push(message);
    }
  });
  const read = source => page.executeJavaScript(source);
  /** `tries` of 50 ms. Starting waits for a frame, and a busy computer draws a window that is not shown late. */
  async function until(expression, tries = 100) {
    for (let i = 0; i < tries; i++) {
      if (await read(expression)) return;
      await delay(50);
    }
    if (process.env.UI_WORKSPACE) log(await read("JSON.stringify([window.transfers,document.body.innerText.slice(0,950)])"));
    throw new Error("화면 상태 대기 실패 " + expression);
  }
  async function click(selector) {
    const { x, y } = await read(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      el.scrollIntoView({ block: "nearest" });
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`);
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    for (const type of ["mousePressed", "mouseReleased"]) {
      await send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
    }
  }
  async function snapshot(name) {
    // A hidden window's first capture can still contain the previous frame.
    await page.capturePage(undefined, { stayHidden: true, stayAwake: true });
    await read("document.fonts.ready.then(() => true)");
    await delay(400);
    const { nodes } = await send("Accessibility.getFullAXTree");
    fs.writeFileSync(path.join(out, name + ".json"), JSON.stringify(nodes, null, 2));
    const image = await page.capturePage(undefined, { stayHidden: true, stayAwake: true });
    assert.ok(!image.isEmpty());
    fs.writeFileSync(path.join(out, name + ".png"), image.toPNG());
  }
  log("시험 창 로딩");
  await win.loadFile(path.join(dist, "index.html"));
  log("로딩 완료");
  await send("Runtime.enable");
  log("화면 수집");
  await until("document.querySelector('#btn-add-ssh')?.offsetWidth && getComputedStyle(document.querySelector('#app-splash')).visibility === 'hidden'");
  assert.equal(await read("typeof window.require"), "undefined");
  assert.equal(await read("localStorage.getItem('ui-test')"), null);
  await read("localStorage.setItem('ui-test', 'isolated')");
  await snapshot("start");
  await click("#btn-add-ssh");
  await until("document.querySelector('#ssh-name').offsetWidth");
  await click("#ssh-name");
  await send("Input.insertText", { text: "시험 서버" });
  await until("document.querySelector('#ssh-name').value === '시험 서버'");
  win.setContentSize(900, 720);
  await until("innerWidth === 900");
  await snapshot("form");
  for (const type of ["keyDown", "keyUp"]) {
    await send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  }
  await until("!document.querySelector('#ssh-name').offsetWidth");
  await snapshot("closed");
  await click('[data-mode-btn="personal"]');
  await until("document.querySelector('[data-new-chat]')?.offsetWidth");
  if (process.env.UI_WORKSPACE) {
    await click("[data-new-chat]");
    await click("[data-goal]");
    await send("Input.insertText", { text: "Local chat" });
    await click("[data-start]");
    await until("!!window.finish");
    await read("window.finish(false,true); window.addEnvironment()");
    await until("document.querySelector('#tasks-list-host [data-new-in]')?.offsetWidth");
    await click("#tasks-list-host [data-new-in]");
    const form = "#task-stage ";
    await until("document.querySelector('#task-stage [data-target]')?.offsetWidth");
    await read("const pick = document.querySelector('#task-stage [data-target]'); pick.value = 'lab'; pick.dispatchEvent(new Event('change',{bubbles:true}))");
    await click(form + "[data-goal]");
    await send("Input.insertText", { text: "Remote chat" });
    assert.equal(await read("document.querySelector('#task-stage [data-auto-result]').checked && document.querySelector('#task-stage [data-share-memory]').checked"), true);
    await snapshot("destination");
    await click(form + "[data-start]");
    await until("document.querySelector('.ho-sheet [data-no]')");
    await click(".ho-sheet [data-no]");
    await until("!document.querySelector('#task-stage .nw').inert");
    assert.equal(await read("document.querySelector('#task-stage [data-goal]').value"), "Remote chat");
    assert.deepEqual(await read("window.transfers"), []);
    await click(form + "[data-start]");
    await until("document.querySelector('.ho-sheet [data-go]')");
    assert.equal(await read("document.querySelector('.ho-sheet [data-remember]').checked"), true);
    await click(".ho-sheet [data-go]");
    const tree = ".tk-env:not(.hidden) ";
    await until("document.querySelectorAll('.tk-env:not(.hidden) [data-open=T1]').length === 2");
    assert.equal(await read("document.querySelectorAll('.tk-env:not(.hidden) [data-project]').length"), 1);
    await snapshot("workspace");
    await click(tree + '[data-owner=""] [data-open=T1]');
    await until("document.querySelector('#task-stage [data-body]')?.innerText.includes('Local chat') && document.querySelector('#task-stage').offsetWidth");
    await click(tree + '[data-owner=lab] [data-open=T1]');
    await until("document.querySelector('.task-stage[data-env=lab] [data-body]')?.innerText.includes('Remote chat')");
    await read("window.setLabOnline(false); window.completeRemote(); window.completeRemote()");
    assert.equal(await read("window.transfers.length"), 1);
    await read("window.setLabOnline(true); window.completeRemote()");
    await until("window.transfers.length >= 2");
    assert.deepEqual(await read("window.transfers"), [["lab", "/demo", true], ["lab", "T1", "/home/demo/copy"]]);
    await click(tree + "[data-new-in]");
    await until("document.querySelector('#task-stage [data-target]')?.value === 'lab'");
    await until("document.querySelector('#task-stage [data-trusted]')?.checked");
    await click(form + "[data-goal]");
    await send("Input.insertText", { text: "Follow up" });
    await click(form + "[data-start]");
    await until("window.transfers.length >= 3");
    assert.deepEqual(await read("window.transfers[2]"), ["lab", "/demo", true]);
    assert.equal(await read("!!document.querySelector('.ho-sheet [data-go]')"), false);
    assert.deepEqual(errors, []);
    return;
  }
  for (const mode of ["chat", "quick", "team", "careful"]) {
    await click("[data-new-chat]");
    await click("[data-how]");
    await click('.ch-menu [data-id="' + mode + '"]');
    await click("[data-goal]");
    await send("Input.insertText", { text: "첫 메시지 " + mode });
    await click("[data-start]");
    await until("document.querySelector('[data-first]')?.innerText.includes('첫 메시지')");
    await click("[data-next]");
    await send("Input.insertText", { text: "다음 질문" });
    assert.equal(await read("getComputedStyle(document.activeElement).cursor"), "text");
    if (mode === "chat") {
      await snapshot("preparing");
      const request = await read("window.request");
      await read("window.finish(true)");
      await until("document.querySelector('[data-unsent-do=retry]')");
      await click("[data-unsent-do=retry]");
      assert.equal(await read("window.request"), request);
    }
    await read("window.finish(false," + (mode === "quick") + ")");
    await until("document.querySelector('[data-say-text]').value === '다음 질문' && document.querySelector('[data-body]').innerText.includes('첫 메시지 " + mode + "')");
    await until("document.querySelector('[data-body]').innerText.includes('시험 응답입니다.')");
    if (mode === "chat") await snapshot("conversation");
    log(mode + " 연결 확인");
  }
  // A long first instruction in doubt: it can be read to its end, and both answers can be clicked.
  await read("window.doubt('긴 지시를 확인하고 정리하세요. '.repeat(400) + '끝')");
  for (const [width, height] of [[1280, 800], [900, 720], [900, 440]]) {
    win.setContentSize(width, height);
    await until("innerWidth === " + width + " && innerHeight === " + height + " && document.querySelector('.tk-unsure-text')?.offsetHeight");
    const r = await read(`(() => {
      const text = document.querySelector(".tk-unsure-text");
      text.scrollTop = text.scrollHeight;
      return { text: text.clientHeight, end: text.scrollTop + text.clientHeight >= text.scrollHeight - 1, scrolled: text.scrollTop > 0,
        body: document.querySelector("[data-body]").clientHeight };
    })()`);
    log("미확인 지시 " + width + "x" + height + " " + JSON.stringify(r));
    assert.ok(r.end && r.scrolled && r.text >= 40 && r.body >= 40);
    for (const act of ["keep-instructions", "resend-instructions"]) {
      await read("window.acted = ''");
      await click('[data-act="' + act + '"]');
      await until("window.acted.startsWith('" + act + "')");
    }
    await snapshot("doubt-" + width + "x" + height);
  }
  // After a review: which buttons there are, what they do, and that both languages fit.
  const found = { verdict: "unverified", defects: [
    { title: "터미널을 직접 열 수 있다는 예외가 안내에 없습니다", severity: "medium", steps: "안내를 읽는다", expected: "예외를 적는다", actual: "적혀 있지 않다" },
    { title: "실패 알림에 내부 코드가 보입니다", severity: "low", steps: "재개를 누른다", expected: "이해할 수 있는 안내", actual: "not_ready" }] };
  const labels = () => read("[...document.querySelectorAll('[data-body] .tk-dec-qa .tk-actions button')].map(b => b.innerText.trim())");
  const review = async (...args) => {
    await read("window.review(" + args.map(a => JSON.stringify(a)).join(",") + ")");
    await until("document.querySelector('[data-body] .tk-dec-qa')");
    await delay(100);
  };
  const words = {
    ko: { fix: "지적 사항 수정 후 재검수", recheck: "AI에게 재검수 맡기기", accept: "이대로 완료", more: "추가 지시 입력" },
    en: { fix: "Fix findings and review again", recheck: "Have AI review again", accept: "Accept as is", more: "Add instructions" },
  };
  for (const lang of ["ko", "en"]) {
    const w = words[lang];
    if (lang === "en") {
      await read("localStorage.setItem('ui-lang', 'en')");
      page.reload();
      await until("window.review && getComputedStyle(document.querySelector('#app-splash')).visibility === 'hidden' && [...document.querySelectorAll('button')].some(b => b.innerText.includes('첫 메시지 careful'))", 400);
      await read("[...document.querySelectorAll('button')].find(b => b.innerText.includes('첫 메시지 careful')).dataset.testRow = ''");
      await click("[data-test-row]");
    }
    for (const [width, height] of [[1280, 800], [900, 720]]) {
      win.setContentSize(width, height);
      await until("innerWidth === " + width + " && innerHeight === " + height);
      await review("qa_unverified", found);
      assert.deepEqual(await labels(), [w.fix, w.recheck, w.accept, w.more]);
      assert.equal(await read("document.querySelector('[data-body] .tk-dec-qa .primary').dataset.pick"), "fix");
      assert.equal(await read("document.querySelector('[data-body] .tk-dec-qa [data-dec-say]').offsetHeight"), 0);
      // Nothing is cut off or runs out of the card.
      assert.ok(await read("[...document.querySelectorAll('[data-body] .tk-dec-qa button, [data-body] .tk-dec-qa p')].filter(b => b.offsetWidth).every(b => { const r = b.getBoundingClientRect(), c = b.closest('.tk-dec').getBoundingClientRect(); return b.scrollWidth <= b.clientWidth + 1 && r.right <= c.right && r.left >= c.left; })"));
      await read("document.querySelector('[data-body] .tk-dec-qa').scrollIntoView({ block: 'nearest' })");
      await snapshot("review-fix-" + lang + "-" + width + "x" + height);
      await review("qa_error", { verdict: "error", summary: "브라우저를 열 수 없습니다" });
      assert.deepEqual(await labels(), [w.recheck, w.accept, w.more]);
      await snapshot("review-env-" + lang + "-" + width + "x" + height);
      // A code of Drift's is said in words.
      await review("qa_error", { verdict: "error", summary: "git_policy" });
      const said = await read("document.querySelector('[data-body] .tk-dec-qa').innerText");
      assert.ok(!said.includes("git_policy") && said.includes(lang === "ko" ? "AI 실행 차단" : "Block AI execution"), said);
      await snapshot("review-code-" + lang + "-" + width + "x" + height);
    }
    // The reason has words of its own, on the card and under Review.
    await review("qa_error", { verdict: "error", summary: "not_usable" });
    const why = lang === "ko" ? "선택한 AI를 사용할 수 없습니다." : "The chosen AI cannot be used.";
    assert.ok((await read("document.querySelector('[data-body] .tk-dec-qa').innerText")).includes(why));
    await snapshot("review-unusable-" + lang);
    await click("[data-head] [data-tab=qa]");
    await until("document.querySelector('[data-body] .tk-round')");
    assert.ok((await read("document.querySelector('[data-body]').innerText")).includes(why));
    await snapshot("review-unusable-tab-" + lang);
    await click("[data-head] [data-tab=chat]");
    // One found something, the other could not run: only the first is a defect, here and under Review.
    await review("qa_partial", found, { status: "passed", summary: "ok" }, { verdict: "error", summary: "session_closed", defects: [{ title: "Chrome missing", severity: "high", steps: "", expected: "", actual: "" }] });
    assert.deepEqual(await labels(), [w.fix, w.recheck, w.accept, w.more]);
    await snapshot("review-partial-" + lang);
    await click("[data-head] [data-tab=qa]");
    await until("document.querySelector('[data-body] .tk-round')");
    const tab = await read("document.querySelector('[data-body]').innerText");
    const [defects, trouble] = lang === "ko" ? ["결함", "실행을 막은 문제(작업물 결함 아님)"] : ["Defects", "What kept it from running (not a defect of the work)"];
    assert.ok(tab.split("\n").filter(l => l.trim() === defects).length === 1 && tab.includes(trouble) && !tab.includes("session_closed"), tab);
    await snapshot("review-tab-" + lang);
    await click("[data-head] [data-tab=chat]");
    await review("qa_unverified", found);
    // Pressed twice before there is an answer: asked once.
    await click("[data-body] .tk-dec-qa [data-pick=fix]");
    await read("document.querySelector('[data-body] .tk-dec-qa [data-pick=fix]').click()");
    assert.deepEqual(await read("window.decided.splice(0)"), [{ option: "fix" }]);
    await read("window.answer({ error: 'brand_new_code' })");
    await until("!document.querySelector('[data-body] .tk-dec-qa.is-busy')");
    await delay(200);
    assert.equal(await read("document.body.innerText.includes('brand_new_code')"), false);
    assert.ok(await read("document.body.innerText.includes(" + JSON.stringify(lang === "ko" ? "요청을 처리하지 못했습니다. 업무의 현재 상태를" : "Check the current state of the task and try again") + ")"));
    await snapshot("review-error-" + lang);
    for (const pick of ["recheck", "accept"]) {
      await click("[data-body] .tk-dec-qa [data-pick=" + pick + "]");
      assert.deepEqual(await read("window.decided.splice(0)"), [{ option: pick }]);
      await read("window.answer({ error: 'gone' })");
      await until("!document.querySelector('[data-body] .tk-dec-qa.is-busy')");
    }
    await click("[data-body] .tk-dec-qa [data-say-open]");
    assert.equal(await read("document.activeElement.matches('[data-body] .tk-dec-qa textarea')"), true);
    await send("Input.insertText", { text: "문구만 바꿔 주세요" });
    await snapshot("review-more-" + lang);
    await click("[data-body] .tk-dec-qa [data-dec-say] button");
    assert.deepEqual(await read("window.decided.splice(0)"), [{ text: "문구만 바꿔 주세요" }]);
    await read("window.answer({ ok: true })");
    log("검수 결정 " + lang + " 확인");
  }
  win.setContentSize(900, 720);
  await until("innerHeight === 720");
  await click("[data-new-chat]");
  await click("[data-goal]");
  await send("Input.insertText", { text: "화면 이동 확인" });
  await click("[data-start]");
  await until("!!document.querySelector('[data-first]')");
  await click("[data-new-chat]");
  await read("window.finish(false,true)");
  assert.ok(await read("document.querySelector('[data-goal]')?.offsetWidth"));
  assert.deepEqual(errors, []);
}

app.whenReady().then(run).then(() => app.exit(0), fail);
