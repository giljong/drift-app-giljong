// Fake window.cursorTerm so the real renderer runs in a plain browser with dummy data.
const listeners = {};
window.__emit = (name, payload) => (listeners[name] || []).forEach((cb) => cb(payload));
const scene = window.__scene || {};
const demoPdf = new URL("demo.pdf", document.currentScript?.src || location.href);

const t = (title, tabId, x, y, w, h, z, extra = {}) => ({ id: "card-" + tabId, kind: "terminal", tabId, minimized: false, title, x, y, w, h, z, ...extra });
const defaultBoard = {
  cards: [
    t("local · ~/proj/web-app", "t1", 480, 130, 560, 340, 1, { cwd: "/Users/demo/proj/web-app" }),
    t("ssh · prod-web", "t2", 860, 400, 520, 320, 2, { sshSessionId: "s1" }),
  ],
  camera: { x: 340, y: 20, zoom: 1 },
};
const sessions = [
  { id: "s1", name: "prod-web", folder: "서비스", host: "203.0.113.10", user: "deploy", port: 22 },
  { id: "s2", name: "staging", folder: "서비스", host: "203.0.113.20", user: "deploy", port: 22 },
  { id: "s3", name: "build-box", folder: "인프라", host: "203.0.113.30", user: "ci", port: 22 },
].map((s) => ({ createdAt: "2026-12-01T09:00:00Z", updatedAt: "2026-12-01T09:00:00Z", ...s }));

const termScripts = scene.termScripts || {
  t1: "\x1b[36m$\x1b[0m npm run dev\r\n\x1b[90m> web-app@1.4.0 dev\x1b[0m\r\n\x1b[32m  ➜  Local:   http://127.0.0.1:5173/\x1b[0m\r\n\x1b[90m  ➜  press h + enter to show help\x1b[0m\r\n",
  t2: "\x1b[36mdeploy@prod-web\x1b[0m:~$ uptime\r\n\x1b[32m 14:02:11 up 42 days,  3:18,  1 user,  load average: 0.12\x1b[0m\r\n\x1b[36mdeploy@prod-web\x1b[0m:~$ df -h /\r\n\x1b[90mFilesystem  Size  Used Avail Use%\x1b[0m\r\n/dev/vda1    40G   11G   27G  29%\r\n",
};

let claudeN = 0;
const data = {
  platform: "darwin",
  getSessions: () => sessions,
  getBoard: () => scene.board || defaultBoard,
  getSettings: () => ({ locale: "ko", ...(scene.settings || {}) }),
  listLocalShells: () => ({ platform: "darwin", shells: [{ id: "zsh", label: "zsh", path: "/bin/zsh" }], defaultId: "zsh" }),
  listPipelines: () => [],
  listClaudeProjects: () => ({ folders: scene.claudeProjects || [] }),
  getAppVersion: () => "0.2.1",
  getHomeDir: () => "/Users/demo",
  getClaudeUsageCache: () => null,
  detectClaude: () => ({ ok: true, path: "/usr/local/bin/claude", source: "path" }),
  readyTerminal: (tabId) => {
    setTimeout(() => window.__emit("onTerminalData", { tabId, data: termScripts[tabId] || "" }), 300);
    return true;
  },
  createLocalTab: () => ({ tabId: "t1", title: "zsh" }),
  openLocal: () => ({ tabId: "t1", title: "zsh" }),
  openSsh: (id) => ({ tabId: "t2", title: sessions.find((x) => x.id === id)?.name || "ssh", kind: "ssh" }),
  openClaude: (i) => {
    claudeN += 1;
    return { tabId: "c" + claudeN, title: i.title, cwd: i.cwd, sessionId: i.sessionId || "sess-" + claudeN, cardId: i.cardId };
  },
  listJournalNotes: () => (scene.notes || []).map((n) => n.meta),
  listJournalFolders: () => scene.folders || [],
  getJournalNote: (id) => (scene.notes || []).find((n) => n.meta.id === (id?.id || id)) || null,
  searchJournalNotes: (q) => (scene.notes || []).filter((n) => (n.meta.title + n.body).includes(q)).map((n) => ({ meta: n.meta, snippet: n.body.slice(0, 80) })),
  saveJournalNote: (i) => { const n = (scene.notes || []).find((x) => x.meta.id === i.id); return n ? { ...n, meta: { ...n.meta, updatedAt: new Date().toISOString() } } : null; },
  startLocalPty: () => ({ ok: true }),
  listDir: (p) => ({ path: p || "/Users/demo", home: "/Users/demo", entries: [
    { name: "proj", path: "/Users/demo/proj", kind: "dir" }, { name: "Documents", path: "/Users/demo/Documents", kind: "dir" },
    { name: "notes.md", path: "/Users/demo/notes.md", kind: "file" } ] }),
  listTabDir: (_t, p) => ({ path: p || "~", home: "/home/deploy", entries: [
    { name: "app", path: "/home/deploy/app", kind: "dir" }, { name: "logs", path: "/home/deploy/logs", kind: "dir" } ] }),
  getTabCwd: () => "/Users/demo/proj/web-app",
  readPdf: async () => { const r = await fetch(scene.pdfUrl || demoPdf); return { data: new Uint8Array(await r.arrayBuffer()) }; },
  readGitGraph: () => scene.gitGraph || { error: "none" },
  readGitPrs: () => scene.gitPrs || null,
  readGitPeek: () => null,
  "permissions.status": () => scene.permissions || { supported: true, screen: true, accessibility: true },
  "potomon.hiddenPc": () => true,
  "inbox.state": () => scene.inbox || { conn: "unconfigured", connError: null, server: { source: "none", url: null, tokenSaved: false, version: null }, prefs: { name: "", channels: [], prefix: "", notify: true, badge: true, hidden: false, answerFolders: [], lastCwdByChannel: {} }, entries: [], presence: [], loading: false, listError: null, checkedAt: 0, qa: [], qaError: null, sent: [] },
  ...(scene.data || {}),
};

const noopUnsub = () => {};
function make(path) {
  return new Proxy(function () {}, {
    get(_t, key) {
      if (key === "then") return undefined;
      const full = path ? `${path}.${String(key)}` : String(key);
      if (full in data) {
        const v = data[full];
        if (full === "platform") return v;
        if (full === "hosts.tasks") return v;
        return typeof v === "function" ? async (...a) => v(...a) : async () => v;
      }
      return make(full);
    },
    apply(_t, _this, args) {
      const name = path.split(".").pop() || "";
      if (/^on[A-Z]/.test(name)) {
        (listeners[name] ||= []).push(args[0]);
        return noopUnsub;
      }
      console.debug("[stub]", path, JSON.stringify(args).slice(0, 80));
      return Promise.resolve(null);
    },
  });
}
window.cursorTerm = make("");
