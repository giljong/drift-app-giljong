/**
 * Which cards the board shows while a team project is chosen.
 *
 * A team project has no folder, and none is ever sent to the server. What ties the two together on
 * this computer are the personal tasks made from its team tasks: their cards, their sessions and
 * the folders they work in.
 */
export type ScopeCard = {
  /** Team task the card's own task came from: "" = a task that did not come from the team, null = no task's card. */
  entry: string | null;
  /** Team project that was chosen when the user opened the card. */
  owner?: string;
  /** Personal project: "" = none, null = the card has no folder. */
  dir: string | null;
};

export type TeamLinks = {
  /** Team task (entry id) → team project; "" = in no project. */
  projectOf: (entry: string) => string | null;
  /** Folders the tasks of a team project work in. */
  dirs: (project: string) => ReadonlySet<string>;
};

export function inTeamProject(c: ScopeCard, project: string, links: TeamLinks): boolean {
  if (c.entry !== null) return c.entry !== "" && links.projectOf(c.entry) === project;
  if (c.owner) return c.owner === project;
  // A note or picture without a folder and without an owner is of no project in particular.
  if (c.dir === null) return true;
  return c.dir !== "" && links.dirs(project).has(c.dir);
}

/** In a personal project: a card opened for a team project shows only where that team project works. */
export function inFolderProject(c: ScopeCard, dir: string, links: TeamLinks): boolean {
  if (c.dir !== null) return c.dir === dir;
  return c.owner ? links.dirs(c.owner).has(dir) : true;
}
