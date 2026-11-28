"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { accessibleProjectIds } from "@mdp/shared";
import { useSession } from "../auth/SessionProvider";
import { fetchProjectList, fetchRounds, type ProjectSummary, type RoundSummary } from "../lib/context-api";

const STORAGE_KEY = "mdp_context";

export interface ProjectContextValue {
  projects: ProjectSummary[];
  projectsLoading: boolean;
  projectsError: boolean;
  /** Failure behind projectsError (time limit, lost connection, server error). */
  projectsFailure: unknown;
  /** Loads the project list again ("Réessayer" after a failure, after creating a project). */
  refetchProjects: () => void;
  project: ProjectSummary | null;
  projectId: string | null;
  rounds: RoundSummary[];
  roundsLoading: boolean;
  /** null means "all rounds". */
  roundId: string | null;
  /** Changes the project in focus; `roundId` puts one of its rounds in focus at the same time (default: all rounds). */
  setProjectId: (id: string, roundId?: string | null) => void;
  setRoundId: (id: string | null) => void;
}

const Ctx = createContext<ProjectContextValue | null>(null);

interface Stored {
  projectId?: string | null;
  roundId?: string | null;
}

function readStored(userId: string): Stored {
  try {
    const raw = window.localStorage.getItem(`${STORAGE_KEY}:${userId}`);
    return raw ? (JSON.parse(raw) as Stored) : {};
  } catch {
    return {};
  }
}

function writeStored(userId: string, value: Stored): void {
  try {
    window.localStorage.setItem(`${STORAGE_KEY}:${userId}`, JSON.stringify(value));
  } catch {
    // Storage may be unavailable (private mode); the selection then lasts for the page only.
  }
}

/**
 * Project and round currently in focus. Shared by every screen (dashboards, map, validation, reports).
 * The list only offers projects the server returns for this user; the server still checks each request.
 */
export function ProjectContextProvider({ children }: { children: ReactNode }) {
  const { user } = useSession();
  const [choice, setChoice] = useState<Stored>({});
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    setChoice(readStored(user.id));
    setHydrated(true);
  }, [user.id]);

  const projectsQuery = useQuery({ queryKey: ["context", "projects"], queryFn: ({ signal }) => fetchProjectList(signal), staleTime: 60_000 });
  const allowed = accessibleProjectIds(user, "project:read");
  const projects = useMemo(
    // An archived project keeps its data but is no longer a working context: it is opened from the Projects screen.
    () => (projectsQuery.data?.items ?? []).filter((p) => p.status !== "archived" && (allowed === "all" || allowed.includes(p.id))),
    [projectsQuery.data, allowed],
  );

  const project = useMemo(() => {
    if (projects.length === 0) return null;
    return projects.find((p) => p.id === choice.projectId) ?? projects[0] ?? null;
  }, [projects, choice.projectId]);

  const roundsQuery = useQuery({
    queryKey: ["context", "rounds", project?.id],
    queryFn: ({ signal }) => fetchRounds(project?.id as string, signal),
    enabled: Boolean(project),
    staleTime: 60_000,
    retry: false,
  });
  const rounds = useMemo(() => roundsQuery.data?.items ?? [], [roundsQuery.data]);
  const roundId = rounds.some((r) => r.id === choice.roundId) ? (choice.roundId ?? null) : null;

  const setProjectId = useCallback(
    (id: string, roundId: string | null = null) => {
      const next = { projectId: id, roundId };
      setChoice(next);
      writeStored(user.id, next);
    },
    [user.id],
  );
  const setRoundId = useCallback(
    (id: string | null) => {
      setChoice((current) => {
        const next = { ...current, projectId: project?.id ?? current.projectId, roundId: id };
        writeStored(user.id, next);
        return next;
      });
    },
    [user.id, project?.id],
  );

  const { refetch } = projectsQuery;
  const refetchProjects = useCallback(() => void refetch(), [refetch]);

  const value = useMemo<ProjectContextValue>(
    () => ({
      projects,
      projectsLoading: projectsQuery.isPending || !hydrated,
      projectsError: projectsQuery.isError,
      projectsFailure: projectsQuery.error,
      refetchProjects,
      project,
      projectId: project?.id ?? null,
      rounds,
      roundsLoading: roundsQuery.isPending && Boolean(project),
      roundId,
      setProjectId,
      setRoundId,
    }),
    [projects, projectsQuery.isPending, projectsQuery.isError, projectsQuery.error, refetchProjects, hydrated, project, rounds, roundsQuery.isPending, roundId, setProjectId, setRoundId],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Current project and round. Other features read the selection here instead of keeping their own. */
export function useProjectContext(): ProjectContextValue {
  const value = useContext(Ctx);
  if (!value) throw new Error("useProjectContext must be used inside ProjectContextProvider");
  return value;
}
