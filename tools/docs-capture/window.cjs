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
  async function until(expression) {
    for (let i = 0; i < 100; i++) {
      if (await read(expression)) return;
      await delay(50);
    }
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
