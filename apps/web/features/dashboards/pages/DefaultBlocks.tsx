"use client";

import { useMemo, type ReactNode } from "react";
import { useDashboard, useDashboards, useIndicators } from "../api/hooks";
import { arrange, type Arrangement } from "../lib/arrange";
import { DashboardProvider } from "../lib/context";
import { roundScope } from "../lib/filters";
import type { Indicator } from "../types";
import type { RoundSummary } from "@/features/shell/lib/context-api";

/**
 * Blocks of the default dashboard of a project, for the detailed screens that now show them (data quality on the
 * collection screen, origins and traveller profile on the flows screen). The stored composition and its filters are
 * read as they are: nothing is duplicated, and a project without these widgets shows nothing.
 */
export function DefaultBlocks({ projectId, round, children }: { projectId: string; round?: RoundSummary | null; children: (a: Arrangement, indicators: readonly Indicator[]) => ReactNode }) {
  const list = useDashboards(projectId);
  const detail = useDashboard(list.data?.find((d) => d.isDefault)?.id);
  const indicators = useIndicators(projectId);
  const scope = useMemo(() => roundScope(round), [round]);
  const filters = useMemo(() => detail.data?.filters ?? {}, [detail.data]);
  const a = useMemo(() => (detail.data && indicators.data ? arrange(detail.data.widgets, indicators.data) : null), [detail.data, indicators.data]);
  if (!a) return null;
  const content = children(a, indicators.data ?? []);
  if (!content) return null;
  return (
    <DashboardProvider projectId={projectId} filters={filters} scope={scope}>
      {content}
    </DashboardProvider>
  );
}
