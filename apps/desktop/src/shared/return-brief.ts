import { projectOf, type Task } from "./task-core";
type Entry = Pick<Task, "id" | "uid" | "rootId" | "projectDir" | "home" | "project" | "events" | "status" | "updatedAt"> & { activitySeq?: number };
export type Receipt = { id: string; cursor: string };
const key = (x: Entry) => JSON.stringify([projectOf(x), x.uid || x.id]);
export function cursorOf(x: Entry): string {
  const tail = x.events?.at(-1);
  return [x.activitySeq ?? 0, x.events?.length, tail?.at, tail?.type, x.status, x.updatedAt].join(":");
}
export function readPositions(initial: Entry[], saved?: Record<string, string>) {
  const marks = new Map<string, string>(saved ? Object.entries(saved) : initial.map(x => [key(x), cursorOf(x)] as const));
  return {
    snapshot: () => Object.fromEntries(marks),
    view(x: Entry) {
      const cursor = cursorOf(x);
      return { cursor, unseen: marks.get(key(x)) !== cursor };
    },
    acknowledge(x: Entry, cursor: string) {
      if (cursor !== cursorOf(x) || marks.get(key(x)) === cursor) return false;
      marks.set(key(x), cursor);
      return true;
    },
  };
}
export function returnGroup(family: Array<Pick<Entry, "status" | "rootId" | "id"> & { unseen?: boolean }>, pending: boolean) {
  if (pending) return "answer";
  const root = family.find(x => x.id === x.rootId);
  if (!root || !family.some(x => x.unseen)) return null;
  if (root.status === "done") return "done";
  if (family.some(x => x.unseen && ["failed", "blocked", "paused"].includes(x.status))) return "stopped";
  return null;
}
