import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { strToU8, zipSync } from "fflate";
import { FEEDBACK_KINDS, FEEDBACK_STATES, feedbackText, type Feedback, type FeedbackApp, type FeedbackInput, type FeedbackState } from "../../src/shared/support";

const ID = /^[0-9a-f-]{36}$/;

/** Reports kept on this computer. Nothing leaves it until the user exports one or sends it to a team. */
export function createFeedback(dir: () => string) {
  const at = (id: string): string => path.join(dir(), id);
  const save = (f: Feedback): Feedback => {
    writeFileSync(path.join(at(f.id), "report.json"), JSON.stringify(f, null, 2), "utf8");
    return f;
  };
  function get(id: string): Feedback | null {
    if (!ID.test(id)) return null;
    try {
      return JSON.parse(readFileSync(path.join(at(id), "report.json"), "utf8")) as Feedback;
    } catch {
      return null;
    }
  }
  return {
    get,
    list: (): Feedback[] =>
      (existsSync(dir()) ? readdirSync(dir()) : []).map(get).filter((f): f is Feedback => f !== null).sort((a, b) => b.at - a.at),
    add(input: FeedbackInput, app: FeedbackApp, extra: { screenshot?: Buffer | null; diagnostics?: string }): Feedback | { error: string } {
      const title = String(input.title ?? "").trim().slice(0, 200);
      if (!title || !FEEDBACK_KINDS.includes(input.kind)) return { error: "bad_request" };
      const f: Feedback = {
        id: randomUUID(), at: Date.now(), kind: input.kind, title, body: String(input.body ?? "").slice(0, 20_000),
        screen: String(input.screen ?? "").slice(0, 100), app, files: [], state: "new",
      };
      mkdirSync(at(f.id), { recursive: true });
      const put = (name: string, data: Buffer | string): void => { writeFileSync(path.join(at(f.id), name), data); f.files.push(name); };
      if (input.screenshot && extra.screenshot) put("screen.png", extra.screenshot);
      if (input.diagnostics && extra.diagnostics) put("diagnostics.txt", extra.diagnostics);
      return save(f);
    },
    paths: (f: Feedback): string[] => f.files.map((n) => path.join(at(f.id), path.basename(n))),
    update(id: string, change: { state?: FeedbackState; team?: Feedback["team"] }): Feedback | null {
      const f = get(id);
      if (!f || (change.state && !FEEDBACK_STATES.includes(change.state))) return null;
      return save({ ...f, ...change });
    },
    remove(id: string): void {
      if (ID.test(id)) rmSync(at(id), { recursive: true, force: true });
    },
    zip(f: Feedback, words: { screen: string; app: string }): Buffer {
      return Buffer.from(
        zipSync({
          "report.txt": strToU8(`${f.title}\n\n${feedbackText(f, words)}\n`),
          "report.json": strToU8(JSON.stringify(f, null, 2)),
          ...Object.fromEntries(f.files.map((n) => [path.basename(n), new Uint8Array(readFileSync(path.join(at(f.id), path.basename(n))))])),
        })
      );
    },
  };
}
export type FeedbackStore = ReturnType<typeof createFeedback>;
