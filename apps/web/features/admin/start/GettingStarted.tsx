"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useQuery } from "@tanstack/react-query";
import { useSession } from "@/features/shell/auth/SessionProvider";
import { useProjectContext } from "@/features/shell/context/ProjectContext";
import { canAnyOf } from "@/features/shell/lib/access";
import { isApiError } from "@/features/shell/lib/api";
import { StatusTag, type Tone } from "@/features/shell/ui/Tags";
import { fetchBatching } from "@/features/workflow/api";
import { fetchUsers } from "../api";
import { fetchCoverage } from "../geo/api";
import { connectorStatus, fetchConnector, fetchForms, type FormRecord } from "../kobo/api";
import { fetchThresholds } from "../thresholds/api";
import { CreateProjectDialog } from "./CreateProjectDialog";

/**
 * Getting-started checklist of the administration overview: what an empty instance still needs before analysts see
 * data. Each step reads its live state from the existing APIs and links to the screen that completes it. Steps are
 * shown only to users holding the matching right. The list disappears when every step is done, or when the user
 * hides it (remembered per user in this browser). SMTP is not listed: no API exposes the mail configuration.
 */

export type StepKey = "project" | "connector" | "forms" | "mapping" | "geography" | "batching" | "thresholds" | "users";
export type StepState = "done" | "todo" | "unknown";

export interface StepView {
  key: StepKey;
  state: StepState;
  href?: string;
}

const STORAGE_KEY = "mdp_setup_dismissed";
const TONE: Record<StepState, Tone> = { done: "success", todo: "warning", unknown: "neutral" };

function readDismissed(userId: string): boolean {
  try {
    return window.localStorage.getItem(`${STORAGE_KEY}:${userId}`) === "1";
  } catch {
    return false;
  }
}

function writeDismissed(userId: string): void {
  try {
    window.localStorage.setItem(`${STORAGE_KEY}:${userId}`, "1");
  } catch {
    // Storage unavailable (private mode): the list stays hidden for this page only.
  }
}

/** A form counts as mapped once a place question is chosen (the date falls back to the submission time). */
export function isMapped(form: FormRecord): boolean {
  const place = form.normalisation?.place;
  return Boolean(place && Object.values(place).some((v) => typeof v === "string" && v !== ""));
}

/** done / todo from a settled query; unknown while loading or after a failure. */
function stateOf<T>(query: { isSuccess: boolean; data?: T }, done: (data: T) => boolean): StepState {
  if (!query.isSuccess || query.data === undefined) return "unknown";
  return done(query.data) ? "done" : "todo";
}

/** Live state of every step the user may act on, and whether all the queries behind them have settled. */
export function useSetupSteps(): { steps: StepView[]; settled: boolean } {
  const { user } = useSession();
  const { projects, projectsLoading, projectId } = useProjectContext();
  const may = {
    project: canAnyOf(user, ["project:create"]),
    connector: canAnyOf(user, ["connector:manage"]),
    forms: canAnyOf(user, ["connector:manage", "form:map"]),
    batching: canAnyOf(user, ["workflow:configure"]),
    thresholds: canAnyOf(user, ["threshold:manage"]),
    users: canAnyOf(user, ["user:manage"]),
  };

  const connector = useQuery({ queryKey: ["admin", "kobo", "connector"], queryFn: ({ signal }) => fetchConnector(signal), enabled: may.connector, retry: false });
  const forms = useQuery({ queryKey: ["admin", "forms"], queryFn: ({ signal }) => fetchForms(signal), enabled: may.forms, retry: false });
  const coverage = useQuery({ queryKey: ["admin", "geo", "coverage"], queryFn: ({ signal }) => fetchCoverage(signal), enabled: may.forms, retry: false });
  const batching = useQuery({
    queryKey: ["workflow", "batching", projectId],
    queryFn: ({ signal }) => fetchBatching(projectId as string, signal),
    enabled: may.batching && Boolean(projectId),
    retry: false,
  });
  const thresholds = useQuery({
    queryKey: ["admin", "thresholds", projectId],
    queryFn: ({ signal }) => fetchThresholds(projectId as string, signal),
    enabled: may.thresholds && Boolean(projectId),
    retry: false,
  });
  const users = useQuery({ queryKey: ["admin", "overview", "users"], queryFn: ({ signal }) => fetchUsers({ limit: 6, offset: 0 }, signal), enabled: may.users, retry: false });

  const attached = (forms.data?.items ?? []).filter((f) => f.projectId);
  const steps: StepView[] = [];
  if (may.project) steps.push({ key: "project", state: projectsLoading ? "unknown" : projects.length > 0 ? "done" : "todo" });
  if (may.connector) steps.push({ key: "connector", state: stateOf(connector, (c) => connectorStatus(c) === "ok"), href: "/admin/kobo" });
  if (may.forms) {
    steps.push({ key: "forms", state: stateOf(forms, () => attached.length > 0), href: "/admin/forms" });
    steps.push({ key: "mapping", state: stateOf(forms, () => attached.length > 0 && attached.every(isMapped)), href: "/admin/forms" });
    steps.push({ key: "geography", state: stateOf(coverage, (c) => c.levels.some((l) => l.total > 0)), href: "/admin/geo" });
  }
  // A refusal (403) means the server does not let this user configure batching: the step is not theirs.
  const batchingRefused = isApiError(batching.error) && batching.error.status === 403;
  if (may.batching && !batchingRefused)
    steps.push({ key: "batching", state: projectId ? stateOf(batching, (b) => !b.isDefault) : "todo", href: "/validation" });
  if (may.thresholds) steps.push({ key: "thresholds", state: projectId ? stateOf(thresholds, (x) => x.items.length > 0) : "todo", href: "/admin/thresholds" });
  if (may.users) steps.push({ key: "users", state: stateOf(users, (u) => u.total > 1), href: "/admin/users" });

  const pending = [
    may.connector && connector.isPending,
    may.forms && (forms.isPending || coverage.isPending),
    may.batching && Boolean(projectId) && batching.isPending,
    may.thresholds && Boolean(projectId) && thresholds.isPending,
    may.users && users.isPending,
    projectsLoading,
  ].some(Boolean);
  return { steps, settled: !pending };
}

export function GettingStarted() {
  const t = useTranslations("adm.start");
  const { user } = useSession();
  const params = useSearchParams();
  const { steps, settled } = useSetupSteps();
  const [hydrated, setHydrated] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [creating, setCreating] = useState(params?.get("create") === "project");

  useEffect(() => {
    setDismissed(readDismissed(user.id));
    setHydrated(true);
  }, [user.id]);

  const done = steps.filter((s) => s.state === "done").length;
  const complete = steps.length > 0 && done === steps.length;
  const dialog = creating ? <CreateProjectDialog onClose={() => setCreating(false)} /> : null;
  if (!hydrated || !settled || dismissed || complete || steps.length === 0) return dialog;

  return (
    <section className="adm-card adm-start" aria-labelledby="adm-start-title" id="adm-start">
      <div className="adm-card-head">
        <h2 id="adm-start-title">{t("title")}</h2>
        <div className="adm-card-side">
          <span className="tiny">{t("progress", { done, total: steps.length })}</span>
          <button
            type="button"
            className="adm-card-link"
            onClick={() => {
              writeDismissed(user.id);
              setDismissed(true);
            }}
          >
            {t("dismiss")}
          </button>
        </div>
      </div>
      <div className="adm-card-body">
        <p className="small adm-intro">{t("intro")}</p>
        <ol className="adm-start-list">
          {steps.map((step) => (
            <li key={step.key} className="adm-start-step" data-state={step.state}>
              <StatusTag tone={TONE[step.state]}>{t(`state.${step.state}`)}</StatusTag>
              <div className="adm-start-text">
                <strong>{t(`steps.${step.key}.label`)}</strong>
                <span className="small">{t(`steps.${step.key}.help`)}</span>
              </div>
              {step.state === "done" ? null : step.key === "project" ? (
                <button type="button" className="adm-card-link" onClick={() => setCreating(true)}>
                  {t("steps.project.action")}
                </button>
              ) : step.href ? (
                <Link href={step.href} className="adm-card-link">
                  {t(`steps.${step.key}.action`)}
                </Link>
              ) : null}
            </li>
          ))}
        </ol>
      </div>
      {dialog}
    </section>
  );
}
