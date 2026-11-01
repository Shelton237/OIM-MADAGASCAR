import { expect, type APIRequestContext, type APIResponse } from "@playwright/test";

/**
 * Thin typed access to the HTTP API, used by the scenarios to prepare a state (which batch is provisional?) and to
 * compare a figure shown on screen with the value the API returns. The same session cookie as the browser is used.
 */
export const DEMO_PROJECT_CODE = "mpox-demo";

export interface ProjectSummary {
  id: string;
  code: string;
  name: string;
}

export interface DatasetItem {
  id: string;
  code: string;
  state: string;
  version: number;
  projectId: string;
}

export async function json<T>(res: APIResponse): Promise<T> {
  expect(res.ok(), `${res.url()} -> ${res.status()} ${await res.text()}`).toBeTruthy();
  return (await res.json()) as T;
}

export async function listProjects(api: APIRequestContext): Promise<ProjectSummary[]> {
  const body = await json<{ items: ProjectSummary[] }>(await api.get("/api/core/projects"));
  return body.items;
}

/** The demonstration project as the current session sees it; fails loudly if the seed was not run. */
export async function demoProject(api: APIRequestContext): Promise<ProjectSummary> {
  const projects = await listProjects(api);
  const demo = projects.find((p) => p.code === DEMO_PROJECT_CODE);
  expect(demo, `project ${DEMO_PROJECT_CODE} not visible to this session (run DEMO_SEED=1 pnpm db:seed-demo)`).toBeTruthy();
  return demo as ProjectSummary;
}

export async function listDatasets(api: APIRequestContext, projectId: string, state?: string): Promise<DatasetItem[]> {
  const params = new URLSearchParams({ projectId, limit: "50", offset: "0" });
  if (state) params.set("state", state);
  const body = await json<{ items: DatasetItem[] }>(await api.get(`/api/core/datasets?${params}`));
  return body.items;
}

export interface SiteItem {
  id: string;
  code: string;
  shortName: string;
}

export async function listSites(api: APIRequestContext, projectId: string): Promise<SiteItem[]> {
  const body = await json<{ items: SiteItem[] }>(await api.get(`/api/analytics/sites?projectId=${encodeURIComponent(projectId)}`));
  return body.items;
}

/** Loose match of a formatted figure: any Unicode space or none between the digit groups. */
export function numberPattern(n: number): RegExp {
  const digits = String(Math.round(n));
  const groups = digits.replace(/\B(?=(\d{3})+(?!\d))/g, "|").split("|");
  return new RegExp(groups.join("[\\s\\u00a0\\u202f]?"));
}
