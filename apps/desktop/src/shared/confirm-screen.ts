/**
 * Is a CLI waiting for a choice that one key can make: folder trust, permission, sign-in?
 * Read off the last lines of its screen, because these come before or without any hook.
 */
const CHOICE = /^[\s│|]*[❯›>▶]\s*(?:\d+[.)]\s+\S|(?:yes|no|allow|deny|accept|trust|proceed|continue|예|아니)\b)/im;
const ASKS = /enter to (?:confirm|continue|select)|press enter|do you trust|trust (?:this|the) (?:folder|directory|files|contents)|do you want to (?:proceed|allow|make|create|run)|would you like to run|\((?:y\/n|yes\/no)\)|\[(?:y\/n)\]/i;

/** A shell waits for a command below it: the question above has been answered. */
const SHELL = /^\S*[^\s❯›].*?[%$#](?:\s|$)/;

export function asksToConfirm(screen: string): boolean {
  const last = screen.split("\n").map((l) => l.trimEnd()).filter(Boolean).slice(-18);
  if (SHELL.test(last.at(-1) ?? "") && !ASKS.test(last.at(-1)!)) return false;
  return ASKS.test(last.join("\n")) || last.some((l) => CHOICE.test(l));
}
