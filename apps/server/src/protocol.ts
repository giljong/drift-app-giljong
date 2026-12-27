/**
 * What the collaboration server and its clients say to each other. Types and plain rules only:
 * the desktop app imports this file as it is. Nothing here has a place for a personal AI's
 * prompts, conversations, logs, folders or accounts, so none can be sent by accident.
 */
export const PROTOCOL = 1;

export type ServerInfo = {
  name: string;
  version: string;
  protocol: number;
  auth: { password: boolean; oidc: { label: string } | null };
  maxFileBytes: number;
  /** What a newer server can do beyond the protocol's first form. A client offers it only when it is named here. */
  features?: string[];
};

/**
 * Work that is kept in another service (Jira, GitHub …). Only what it is called and where it lies: the server
 * holds no account there and asks nothing of it. Everybody reads and writes there with their own.
 */
export const EXTERNAL_SERVICES = ["jira", "asana", "github", "gitlab", "slack", "linear", "notion"] as const;
export type ExternalProject = { service: (typeof EXTERNAL_SERVICES)[number]; site: string; id: string; key: string; name: string; url: string };
/** `uid` is the same for everybody who looks at the issue. */
export type ExternalRef = { uid: string; service: ExternalProject["service"]; site: string; id: string; at: string; key: string; url: string; project: Omit<ExternalProject, "service" | "site"> };

export type User = { id: string; name: string; email: string; about: string };
/** `disabled`: the account was closed; the name stays readable in the history. */
export type Member = User & { active: boolean; joinedAt: number };
export type Workspace = { id: string; name: string; seq: number };

export type SessionInfo = { id: string; device: string; createdAt: number; lastUsedAt: number; expiresAt: number; current: boolean };
export type LoginResult = { token: string; expiresAt: number; user: User; workspaces: Workspace[] };

/** Who did it. An AI never acts on its own: `userId` is the person it works for. */
export type Actor = { userId: string; agent: string | null };

export const TEAM_STATUSES = ["todo", "doing", "review", "done", "cancelled"] as const;
export type TeamStatus = (typeof TEAM_STATUSES)[number];
/** How far a personal AI is, as coarse as the team needs it. */
export const RUN_STATES = ["working", "waiting", "done", "failed", "stopped"] as const;
export type RunState = (typeof RUN_STATES)[number];
export const isActiveRun = (s: RunState): boolean => s === "working" || s === "waiting";

export type TeamProject = { id: string; name: string; about: string; archived: boolean; /** Projects of other services whose issues belong here. */ links?: ExternalProject[]; version: number; seq: number };
export type TeamTask = {
  id: string;
  number: number;
  projectId: string | null;
  title: string;
  body: string;
  status: TeamStatus;
  requesterId: string;
  assigneeId: string | null;
  /** The personal AI that has the task now, or had it last. */
  run: TeamRun | null;
  /** The issue it stands for. */
  external?: ExternalRef | null;
  version: number;
  seq: number;
  createdAt: number;
  updatedAt: number;
};
export type TeamRun = { id: string; userId: string; agent: string; state: RunState; startedAt: number; updatedAt: number };
export type TeamFile = { id: string; name: string; size: number };
/** taskId null: the workspace's own conversation. */
export type TeamMessage = { id: string; taskId: string | null; actor: Actor; text: string; at: number; seq: number };
/** A result somebody chose to share. */
export type TeamResult = { id: string; taskId: string; actor: Actor; text: string; files: TeamFile[]; at: number; seq: number };
export type TeamActivity = { seq: number; taskId: string | null; actor: Actor; kind: ActivityKind; data: Record<string, string | null>; at: number };
export type ActivityKind =
  | "task.created" | "task.edited" | "task.status" | "task.assigned"
  | "run.started" | "run.state" | "result.shared" | "message"
  | "project.created" | "project.edited" | "member.joined" | "member.removed" | "invite.created" | "workspace.renamed";

/** Everything in a workspace that changed after `since`. `reset`: throw the old copy away first. */
export type SyncPage = {
  workspace: Workspace;
  reset: boolean;
  members: Member[];
  projects: TeamProject[];
  tasks: TeamTask[];
  messages: TeamMessage[];
  results: TeamResult[];
  activity: TeamActivity[];
};

export const NOTICE_KINDS = ["assigned", "status", "message", "result"] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];
export type TeamNotice = { id: string; workspaceId: string; taskId: string | null; kind: NoticeKind; actor: Actor; text: string; at: number; read: boolean };

/** `external`: when the workspace has a task for that issue already, the answer is that one and nothing is made. */
export type TaskInput = { id: string; projectId?: string | null; title: string; body?: string; assigneeId?: string | null; external?: ExternalRef; agent?: string | null };
/** `version`: the one the change was made from. The server refuses it when somebody was faster. */
export type TaskPatch = { version: number; title?: string; body?: string; status?: TeamStatus; assigneeId?: string | null; projectId?: string | null; agent?: string | null };
export type RunInput = { id: string; agent: string; state: RunState; /** Take over from a person whose AI has it. */ takeOver?: boolean };
export type ResultInput = { id: string; text: string; fileIds?: string[]; agent?: string | null };
export type MessageInput = { id: string; taskId?: string | null; text: string; agent?: string | null };

export type ErrorCode =
  | "bad_request" | "not_found" | "too_large"
  /** No session, or it ended: sign in again. */
  | "signed_out"
  | "bad_login" | "too_many_tries" | "bad_invite" | "email_taken" | "account_disabled" | "sso_failed"
  /** Someone changed it first; `current` holds the newer one. */
  | "conflict"
  /** Another person's AI has the task; `current` holds it. */
  | "busy"
  | "last_member" | "unavailable" | "internal";
export type ApiError = { error: ErrorCode; message: string; current?: unknown };

/** Socket events. A change is only announced; the client then asks for what is new. */
export type ServerEvents = {
  changed: (p: { workspaceId: string; seq: number }) => void;
  notice: () => void;
  presence: (p: { workspaceId: string; online: string[] }) => void;
  /** Memberships changed, or news may have been missed: load /api/me and every workspace again. */
  me: () => void;
  signed_out: (p: { reason: "ended" | "disabled" }) => void;
};
