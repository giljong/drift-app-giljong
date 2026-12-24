import { existsSync } from "node:fs";
import type { TaskAgent } from "../src/shared/task-core";

/** Where the user said an AI tool is (Settings › Help). Asked before Drift looks for it itself. */
let own: Partial<Record<TaskAgent, string>> = {};

export const setCliPaths = (paths: Partial<Record<TaskAgent, string>>): void => { own = { ...paths }; };
/** A file that is gone does not count: the tool may have moved with an update, and Drift can find it again. */
export const ownCliPath = (agent: TaskAgent): string | null => (own[agent] && existsSync(own[agent]) ? own[agent] : null);
