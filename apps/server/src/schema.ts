import { sql } from "drizzle-orm";
import { bigint, boolean, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { ActivityKind, ExternalProject, ExternalRef, NoticeKind, RunState, TeamStatus } from "./protocol.js";

const at = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const created = () => at("created_at").notNull().defaultNow();
/** Position of the last change in its workspace (see Team.change). */
const seq = () => bigint("seq", { mode: "number" }).notNull();

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull(),
  name: text("name").notNull(),
  about: text("about").notNull().default(""),
  /** Empty for people who only use single sign-on. */
  passwordHash: text("password_hash"),
  disabledAt: at("disabled_at"),
  createdAt: created(),
}, (t) => [uniqueIndex("users_email").on(sql`lower(${t.email})`)]);

/** An account at the organization's identity provider. */
export const identities = pgTable("identities", {
  issuer: text("issuer").notNull(),
  subject: text("subject").notNull(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  createdAt: created(),
}, (t) => [primaryKey({ columns: [t.issuer, t.subject] })]);

export const sessions = pgTable("sessions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  /** SHA-256 of the token: the database alone lets nobody in. */
  tokenHash: text("token_hash").notNull().unique(),
  device: text("device").notNull(),
  createdAt: created(),
  lastUsedAt: at("last_used_at").notNull().defaultNow(),
  expiresAt: at("expires_at").notNull(),
}, (t) => [index("sessions_user").on(t.userId)]);

export const workspaces = pgTable("workspaces", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  seq: bigint("seq", { mode: "number" }).notNull().default(0),
  taskCount: integer("task_count").notNull().default(0),
  createdAt: created(),
});

const inWorkspace = () => uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" });

export const members = pgTable("members", {
  workspaceId: inWorkspace(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  joinedAt: at("joined_at").notNull().defaultNow(),
  /** Kept after leaving, so that names in the history stay readable. */
  removedAt: at("removed_at"),
}, (t) => [primaryKey({ columns: [t.workspaceId, t.userId] }), index("members_user").on(t.userId)]);

/** One-time codes: join a workspace, or set a new password. */
export const codes = pgTable("codes", {
  hash: text("hash").primaryKey(),
  kind: text("kind").$type<"invite" | "reset">().notNull(),
  workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
  userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: created(),
  expiresAt: at("expires_at").notNull(),
  usedAt: at("used_at"),
});

/** A sign-in through the browser that is still under way. */
export const signIns = pgTable("sign_ins", {
  state: text("state").primaryKey(),
  nonce: text("nonce").notNull(),
  verifier: text("verifier").notNull(),
  /** Where the app waits, and what proves that it is the app that began. */
  returnTo: text("return_to").notNull(),
  clientState: text("client_state").notNull(),
  challenge: text("challenge").notNull(),
  inviteHash: text("invite_hash"),
  codeHash: text("code_hash").unique(),
  userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
  expiresAt: at("expires_at").notNull(),
});

export const projects = pgTable("projects", {
  id: uuid("id").primaryKey(),
  workspaceId: inWorkspace(),
  name: text("name").notNull(),
  about: text("about").notNull().default(""),
  archived: boolean("archived").notNull().default(false),
  links: jsonb("links").$type<ExternalProject[]>().notNull().default([]),
  version: integer("version").notNull().default(1),
  seq: seq(),
  createdAt: created(),
}, (t) => [index("projects_sync").on(t.workspaceId, t.seq)]);

export type RunRow = { id: string; userId: string; agent: string; state: RunState; startedAt: number; updatedAt: number };

export const tasks = pgTable("tasks", {
  id: uuid("id").primaryKey(),
  workspaceId: inWorkspace(),
  number: integer("number").notNull(),
  projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
  title: text("title").notNull(),
  body: text("body").notNull().default(""),
  status: text("status").$type<TeamStatus>().notNull().default("todo"),
  requesterId: uuid("requester_id").notNull().references(() => users.id),
  assigneeId: uuid("assignee_id").references(() => users.id),
  run: jsonb("run").$type<RunRow>(),
  external: jsonb("external").$type<ExternalRef>(),
  version: integer("version").notNull().default(1),
  seq: seq(),
  createdAt: created(),
  updatedAt: at("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("tasks_number").on(t.workspaceId, t.number), index("tasks_sync").on(t.workspaceId, t.seq), uniqueIndex("tasks_external").on(t.workspaceId, sql`(${t.external}->>'uid')`)]);

export const messages = pgTable("messages", {
  id: uuid("id").primaryKey(),
  workspaceId: inWorkspace(),
  taskId: uuid("task_id").references(() => tasks.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id),
  agent: text("agent"),
  text: text("text").notNull(),
  seq: seq(),
  createdAt: created(),
}, (t) => [index("messages_sync").on(t.workspaceId, t.seq)]);

export const results = pgTable("results", {
  id: uuid("id").primaryKey(),
  workspaceId: inWorkspace(),
  taskId: uuid("task_id").notNull().references(() => tasks.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id),
  agent: text("agent"),
  text: text("text").notNull(),
  seq: seq(),
  createdAt: created(),
}, (t) => [index("results_sync").on(t.workspaceId, t.seq)]);

/** The bytes are on disk under DATA_DIR/files. */
export const files = pgTable("files", {
  id: uuid("id").primaryKey(),
  workspaceId: inWorkspace(),
  resultId: uuid("result_id").references(() => results.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id),
  name: text("name").notNull(),
  size: integer("size").notNull(),
  sha256: text("sha256").notNull(),
  createdAt: created(),
}, (t) => [index("files_result").on(t.resultId)]);

/** What happened, in order. Rows are never changed. */
export const activity = pgTable("activity", {
  workspaceId: inWorkspace(),
  seq: seq(),
  taskId: uuid("task_id").references(() => tasks.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id),
  agent: text("agent"),
  kind: text("kind").$type<ActivityKind>().notNull(),
  data: jsonb("data").$type<Record<string, string | null>>().notNull().default({}),
  createdAt: created(),
}, (t) => [primaryKey({ columns: [t.workspaceId, t.seq] }), index("activity_task").on(t.taskId)]);

export const notices = pgTable("notices", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** The person to tell. */
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  workspaceId: inWorkspace(),
  taskId: uuid("task_id").references(() => tasks.id, { onDelete: "cascade" }),
  kind: text("kind").$type<NoticeKind>().notNull(),
  byUserId: uuid("by_user_id").notNull().references(() => users.id),
  agent: text("agent"),
  text: text("text").notNull(),
  createdAt: created(),
  readAt: at("read_at"),
}, (t) => [index("notices_user").on(t.userId, t.createdAt)]);
