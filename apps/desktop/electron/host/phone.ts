/**
 * The phones of the user, straight at this host: the same link as on a computer with a window (electron/mobile), but on
 * one private address only. A host may stand on the internet; there not even the port is to be seen.
 */
import type { SecretStore } from "../secret-store";
import { createMobileService, ownAddresses, type MobileChange } from "../mobile/service";
import type { Task } from "../../src/shared/task-core";
import type { TaskNotice } from "../tasks/engine";
import type { HostCore } from "./core";
import type { HostExtras } from "./server";
import { isWsl } from "./system";

/**
 * The link needs a certificate with a key that stays, and a computer without a window has no key store of its system.
 * Whether a file only this user can read is good enough is for the user of Drift to decide, and is not decided. Until
 * then nothing is written, and the link says why it stays off.
 */
export const noKeyStore: SecretStore = { ready: async () => undefined, available: async () => false, has: () => false, get: () => "", set: async () => false };

/** A Linux in Windows has a network of its own that no phone reaches, except by its own VPN. */
export const phoneAddresses = (): string[] => ownAddresses().filter((a) => !isWsl() || a.startsWith("100."));

export function hostPhone(deps: {
  dataDir: string;
  core: Pick<HostCore, "service">;
  name: string;
  app: string;
  locale: () => "ko" | "en";
  /** Tells whoever has its settings open. */
  changed: (view: unknown) => void;
  secrets?: SecretStore;
  addresses?: () => string[];
}) {
  const link = createMobileService({
    dataDir: () => deps.dataDir,
    secrets: deps.secrets ?? noKeyStore,
    tasks: deps.core.service.client,
    hostName: deps.name,
    appVersion: deps.app,
    locale: deps.locale,
    only: deps.addresses ?? phoneAddresses,
    changed: deps.changed,
    // The folder is chosen at the desktop and comes with the request.
    pickFolder: async () => null,
    // Going on in the background is what a host does; whether the computer sleeps is its own matter.
    settings: () => undefined,
    teamRequest: async () => ({ error: "not_here" }),
  });
  return {
    channels: {
      "host:mobile": () => link.view(),
      "host:mobile-act": (a) => link.change((a ?? {}) as MobileChange),
    } satisfies HostExtras as HostExtras,
    start: link.start,
    /** What the task service tells its windows. */
    news(channel: string): void {
      if (channel === "tasks:changed") link.tasksChanged();
      else if (channel === "tasks:live") link.liveChanged();
    },
    notice: (task: Task, kind: TaskNotice): void => link.notice(task, kind),
    dispose: link.dispose,
  };
}
export type HostPhone = ReturnType<typeof hostPhone>;
