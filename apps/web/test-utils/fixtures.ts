import { http, HttpResponse } from "msw";
import type { CommentThread, DatasetDetail, DatasetListItem, DatasetSummary } from "@/features/workflow/api";
import { server } from "./server";
import { ADMIN } from "./users";

/** Synthetic data only (no real project, site or person). */
export const PROJECT = {
  id: "p0000000-0000-4000-8000-000000000001",
  countryId: ADMIN.countryId,
  code: "FMP-2026",
  name: "Flow monitoring",
  description: null,
  status: "active",
};

export function mockContext(rounds: { id: string; label: string; from?: string; to?: string }[] = [{ id: "r1", label: "Round 1" }]) {
  server.use(
    http.get("*/api/core/projects", () => HttpResponse.json({ items: [PROJECT] })),
    http.get("*/api/core/periods", () => HttpResponse.json({ items: rounds })),
    http.get("*/api/core/settings/disclaimer", () => HttpResponse.json({ text: {} })),
  );
}

export const LOT_A: DatasetListItem = {
  id: "d1",
  code: "S11",
  projectId: PROJECT.id,
  projectName: PROJECT.name,
  periodLabel: "Semaine 11",
  submissionCount: 120,
  state: "provisional",
  provisional: true,
  note: null,
  version: 3,
  lastAction: { label: "Libéré en lecture", at: "2026-03-10T08:00:00Z", actor: "Bob Analyst" },
};

export const LOT_B: DatasetListItem = {
  ...LOT_A,
  id: "d2",
  code: "S12",
  periodLabel: "Semaine 12",
  state: "under_review",
  provisional: true,
  version: 1,
  submissionCount: 80,
};

export const SUMMARY: DatasetSummary = {
  states: [
    { state: "provisional", datasets: 1, submissions: 120 },
    { state: "under_review", datasets: 1, submissions: 80 },
  ],
  avgDaysIngestToPublish: null,
};

export function detail(item: DatasetListItem, allowed: DatasetDetail["allowedTransitions"] = []): DatasetDetail {
  return { ...item, blockers: [], exportable: false, allowedTransitions: allowed };
}

export const THREAD: CommentThread = {
  id: "t1",
  level: "dataset",
  submissionId: null,
  fieldName: null,
  author: { id: "u9", name: "Hana Reviewer", roles: ["hq_reviewer"] },
  createdAt: "2026-03-11T09:30:00Z",
  body: "Please check the totals for week 11.",
  resolved: false,
  resolvedAt: null,
  resolvedBy: null,
  replies: [],
};

export interface WorkflowMock {
  items: DatasetListItem[];
  details: Record<string, DatasetDetail>;
  threads?: CommentThread[];
  transitions: unknown[];
  comments: unknown[];
}

/** Registers the workflow endpoints; the returned object records what the page sent. */
export function mockWorkflow(init: Partial<WorkflowMock> & { summary?: DatasetSummary } = {}): WorkflowMock {
  const state: WorkflowMock = {
    items: init.items ?? [LOT_A, LOT_B],
    details: init.details ?? { d1: detail(LOT_A), d2: detail(LOT_B) },
    threads: init.threads ?? [THREAD],
    transitions: [],
    comments: [],
  };
  server.use(
    http.get("*/api/core/datasets/summary", () => HttpResponse.json(init.summary ?? SUMMARY)),
    http.get("*/api/core/datasets", ({ request }) => {
      const st = new URL(request.url).searchParams.get("state");
      const list = st ? state.items.filter((i) => i.state === st) : state.items;
      return HttpResponse.json({ items: list, total: list.length });
    }),
    http.get("*/api/core/datasets/:id", ({ params }) => {
      const d = state.details[String(params.id)];
      return d ? HttpResponse.json(d) : HttpResponse.json({ error: { code: "not_found", message: "x" } }, { status: 404 });
    }),
    http.post("*/api/core/datasets/:id/transitions", async ({ request }) => {
      state.transitions.push(await request.json());
      return HttpResponse.json(detail(LOT_A));
    }),
    http.get("*/api/core/datasets/:id/comments", () => HttpResponse.json({ items: state.threads })),
    http.post("*/api/core/datasets/:id/comments", async ({ request }) => {
      state.comments.push(await request.json());
      return HttpResponse.json(THREAD, { status: 201 });
    }),
    http.post("*/api/core/comments/:tid/resolve", async ({ request }) => {
      state.comments.push(await request.json());
      return HttpResponse.json({ ...THREAD, resolved: true });
    }),
    http.get("*/api/core/datasets/:id/records", () => HttpResponse.json({ items: [], total: 0 })),
    http.get("*/api/core/datasets/:id/history", () => HttpResponse.json({ items: [] })),
  );
  return state;
}
