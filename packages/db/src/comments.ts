import { and, asc, eq, inArray } from "drizzle-orm";
import {
  can,
  rolesOnProject,
  visibleStates,
  type AuthUser,
  type CommentLevel,
  type CreateCommentInput,
  type DatasetState,
  type Membership,
  type Role,
} from "@mdp/shared";
import { recordAudit } from "./audit";
import type { Db, Executor } from "./client";
import { auditActor, type RequestContext, type SessionUser } from "./context";
import { loadDatasetAccess } from "./datasets";
import { ServiceError } from "./errors";
import { enqueueDatasetNotification } from "./notifications";
import { memberships, projects, users } from "./schema";
import { comments, datasetSubmissions, type CommentRow } from "./schema-core";

/**
 * Comment threads at dataset, record and field level (R-VW-2). Threads are one level deep: a root comment
 * carries the target, replies inherit it. Comments are immutable (database trigger); a thread is resolved
 * or reopened, never edited or deleted. Everything is attributable and audited.
 */

export interface CommentAuthor {
  id: string | null;
  name: string | null;
  roles: Role[];
}

export interface CommentView {
  id: string;
  parentId: string | null;
  author: CommentAuthor;
  body: string;
  mentions: string[];
  createdAt: Date;
}

export interface ThreadView extends CommentView {
  threadId: string;
  level: CommentLevel;
  submissionId: string | null;
  fieldName: string | null;
  resolved: boolean;
  resolvedAt: Date | null;
  resolvedBy: { id: string | null; name: string | null } | null;
  replies: CommentView[];
}

async function authorsOf(db: Executor, projectId: string, rows: CommentRow[]) {
  const ids = [...new Set(rows.flatMap((r) => [r.authorId, r.resolvedBy]).filter((x): x is string => !!x))];
  const names = new Map<string, string>();
  const roles = new Map<string, Role[]>();
  if (ids.length) {
    for (const u of await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids))) names.set(u.id, u.name);
    const grants = await db
      .select({ userId: memberships.userId, role: memberships.role, projectId: memberships.projectId })
      .from(memberships)
      .where(inArray(memberships.userId, ids));
    for (const g of grants) {
      if (g.projectId === projectId || g.role === "administrator") roles.set(g.userId, [...(roles.get(g.userId) ?? []), g.role as Role]);
    }
  }
  return { names, roles };
}

/** Threads of a dataset, oldest first, replies nested. Visibility follows the dataset's. */
export async function listThreads(
  db: Executor,
  user: SessionUser,
  datasetId: string,
  filter: { level?: CommentLevel; submissionId?: string; resolved?: boolean } = {},
): Promise<ThreadView[]> {
  const { project } = await loadDatasetAccess(db, user, datasetId);
  const rows = await db.select().from(comments).where(eq(comments.datasetId, datasetId)).orderBy(asc(comments.createdAt), asc(comments.id));
  const { names, roles } = await authorsOf(db, project.id, rows);
  const view = (r: CommentRow): CommentView => ({
    id: r.id,
    parentId: r.parentId,
    author: { id: r.authorId, name: r.authorId ? (names.get(r.authorId) ?? null) : null, roles: r.authorId ? (roles.get(r.authorId) ?? []) : [] },
    body: r.body,
    mentions: r.mentions,
    createdAt: r.createdAt,
  });
  const replies = new Map<string, CommentView[]>();
  for (const r of rows) if (r.parentId) replies.set(r.parentId, [...(replies.get(r.parentId) ?? []), view(r)]);
  return rows
    .filter((r) => !r.parentId)
    .filter((r) => !filter.level || r.level === filter.level)
    .filter((r) => !filter.submissionId || r.submissionId === filter.submissionId)
    .filter((r) => filter.resolved === undefined || !!r.resolvedAt === filter.resolved)
    .map((r) => ({
      ...view(r),
      threadId: r.id,
      level: r.level,
      submissionId: r.submissionId,
      fieldName: r.fieldName,
      resolved: !!r.resolvedAt,
      resolvedAt: r.resolvedAt,
      resolvedBy: r.resolvedAt ? { id: r.resolvedBy, name: r.resolvedBy ? (names.get(r.resolvedBy) ?? null) : null } : null,
      replies: replies.get(r.id) ?? [],
    }));
}

/** Mentioned users must belong to the project and be able to see the dataset; otherwise validation_failed. */
async function checkMentions(tx: Executor, ids: string[], projectId: string, state: DatasetState) {
  if (!ids.length) return;
  const [project] = await tx.select().from(projects).where(eq(projects.id, projectId));
  const found = await tx.select().from(users).where(and(inArray(users.id, ids), eq(users.status, "active")));
  const grants = await tx
    .select({ userId: memberships.userId, projectId: memberships.projectId, role: memberships.role })
    .from(memberships)
    .where(inArray(memberships.userId, ids));
  const invalid = ids.filter((id) => {
    const u = found.find((f) => f.id === id);
    if (!u || !project) return true;
    const au: AuthUser = {
      id: u.id,
      countryId: u.countryId,
      status: "active",
      memberships: grants.filter((g) => g.userId === id).map((g): Membership => ({ projectId: g.projectId, role: g.role as Role })),
    };
    return !visibleStates(rolesOnProject(au, project)).includes(state);
  });
  if (invalid.length) throw new ServiceError("validation_failed", "Mentioned users must be members of the project", { invalidMentions: invalid });
}

/** Adds a root comment (any level) or a reply. Requires `comment:write` on the project. */
export async function createComment(db: Db, ctx: RequestContext, datasetId: string, input: CreateCommentInput): Promise<ThreadView | CommentView> {
  return db.transaction(async (tx) => {
    const access = await loadDatasetAccess(tx, ctx.actor, datasetId, { action: "comment:write" });
    const { dataset, project } = access;

    let level: CommentLevel = input.level;
    let submissionId: string | null = input.submissionId ?? null;
    let fieldName: string | null = input.fieldName ?? null;
    let parent: CommentRow | undefined;
    if (input.parentId) {
      [parent] = await tx.select().from(comments).where(and(eq(comments.id, input.parentId), eq(comments.datasetId, datasetId)));
      if (!parent) throw new ServiceError("not_found", "Comment thread not found");
      if (parent.parentId) throw new ServiceError("validation_failed", "Replies attach to the root of a thread", [{ path: ["parentId"], message: "not a thread root" }]);
      level = parent.level;
      submissionId = parent.submissionId;
      fieldName = parent.fieldName;
    } else if (submissionId) {
      const [link] = await tx
        .select({ id: datasetSubmissions.submissionId })
        .from(datasetSubmissions)
        .where(and(eq(datasetSubmissions.datasetId, datasetId), eq(datasetSubmissions.submissionId, submissionId)));
      if (!link) throw new ServiceError("validation_failed", "The record does not belong to this dataset", [{ path: ["submissionId"], message: "not in dataset" }]);
    }
    const mentions = [...new Set(input.mentions)];
    await checkMentions(tx, mentions, project.id, dataset.state);

    const [row] = await tx
      .insert(comments)
      .values({
        countryId: project.countryId,
        projectId: project.id,
        datasetId,
        parentId: parent?.id ?? null,
        level,
        submissionId,
        fieldName,
        authorId: ctx.actor.id,
        body: input.body,
        mentions,
      })
      .returning();
    const created = row as CommentRow;

    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId: project.countryId,
      projectId: project.id,
      action: "comment.create",
      entityType: "comment",
      entityId: created.id,
      next: { datasetId, parentId: created.parentId, level, submissionId, fieldName, mentions, length: input.body.length },
      ip: ctx.ip,
      requestId: ctx.requestId,
    });

    // Replies notify the thread's participants; a new thread notifies the project (preferences apply).
    let participants: string[] = [];
    if (parent) {
      const same = await tx
        .select({ authorId: comments.authorId, id: comments.id, parentId: comments.parentId })
        .from(comments)
        .where(eq(comments.datasetId, datasetId));
      participants = same.filter((c) => c.id === parent!.id || c.parentId === parent!.id).map((c) => c.authorId).filter((x): x is string => !!x);
    }
    await enqueueDatasetNotification(tx, {
      event: "comment_added",
      dataset,
      project,
      actor: { id: ctx.actor.id, name: ctx.actor.name },
      targetRoles: parent ? [] : undefined,
      extraUserIds: [...participants, ...mentions],
    });

    const author: CommentAuthor = { id: ctx.actor.id, name: ctx.actor.name, roles: rolesOnProject(ctx.actor, project) };
    const base: CommentView = { id: created.id, parentId: created.parentId, author, body: created.body, mentions, createdAt: created.createdAt };
    if (parent) return base;
    return { ...base, threadId: created.id, level, submissionId, fieldName, resolved: false, resolvedAt: null, resolvedBy: null, replies: [] };
  });
}

/**
 * Resolves or reopens a thread (R-VW-2). Allowed to holders of `comment:resolve` (HQ reviewers, managers,
 * analysts by default) and to the thread's author.
 */
export async function setThreadResolved(db: Db, ctx: RequestContext, commentId: string, resolved: boolean): Promise<{ id: string; resolved: boolean; resolvedAt: Date | null }> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(comments).where(eq(comments.id, commentId)).for("update");
    if (!row) throw new ServiceError("not_found", "Comment not found");
    const { project } = await loadDatasetAccess(tx, ctx.actor, row.datasetId);
    if (row.parentId) throw new ServiceError("validation_failed", "Only the root of a thread can be resolved");
    const isAuthor = row.authorId === ctx.actor.id;
    if (!can(ctx.actor, "comment:resolve", project) && !(isAuthor && can(ctx.actor, "comment:write", project))) {
      throw new ServiceError("forbidden", "Not allowed");
    }
    if (!!row.resolvedAt === resolved) return { id: row.id, resolved, resolvedAt: row.resolvedAt };
    const now = new Date();
    await tx
      .update(comments)
      .set(resolved ? { resolvedAt: now, resolvedBy: ctx.actor.id } : { resolvedAt: null, resolvedBy: null })
      .where(eq(comments.id, commentId));
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId: project.countryId,
      projectId: project.id,
      action: resolved ? "comment.resolve" : "comment.reopen",
      entityType: "comment",
      entityId: commentId,
      previous: { resolved: !resolved },
      next: { resolved, datasetId: row.datasetId },
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    return { id: row.id, resolved, resolvedAt: resolved ? now : null };
  });
}
