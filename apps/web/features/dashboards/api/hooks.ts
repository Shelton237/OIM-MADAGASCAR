"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import * as api from "./endpoints";
import type { QuerySpec } from "../types";

const META_STALE = 5 * 60_000;

export const useIndicators = (projectId: string | undefined) =>
  useQuery({
    queryKey: ["dash", "indicators", projectId],
    queryFn: ({ signal }) => api.fetchIndicators(projectId as string, signal),
    enabled: Boolean(projectId),
    staleTime: META_STALE,
  });

export const useSites = (projectId: string | undefined) =>
  useQuery({
    queryKey: ["dash", "sites", projectId],
    queryFn: ({ signal }) => api.fetchSites(projectId as string, signal),
    enabled: Boolean(projectId),
    staleTime: META_STALE,
  });

export const useAdminUnits = (projectId: string | undefined) =>
  useQuery({
    queryKey: ["dash", "units", projectId],
    queryFn: ({ signal }) => api.fetchAdminUnits(projectId as string, signal),
    enabled: Boolean(projectId),
    staleTime: META_STALE,
  });

export const useForms = (projectId: string | undefined) =>
  useQuery({
    queryKey: ["dash", "forms", projectId],
    queryFn: ({ signal }) => api.fetchForms(projectId as string, signal),
    enabled: Boolean(projectId),
    staleTime: META_STALE,
  });

export const useFormFields = (formId: string | undefined) =>
  useQuery({
    queryKey: ["dash", "form-fields", formId],
    queryFn: ({ signal }) => api.fetchFormFields(formId as string, signal),
    enabled: Boolean(formId),
    staleTime: META_STALE,
  });

export function useWidgetQuery(spec: QuerySpec, enabled: boolean) {
  return useQuery({
    queryKey: ["dash", "query", spec],
    queryFn: ({ signal }) => api.queryWidget(spec, signal),
    enabled,
    placeholderData: keepPreviousData,
  });
}

export const useDashboards = (projectId: string | undefined) =>
  useQuery({
    queryKey: ["dash", "dashboards", projectId],
    queryFn: ({ signal }) => api.fetchDashboards(projectId as string, signal),
    enabled: Boolean(projectId),
  });

export const useDashboard = (id: string | undefined) =>
  useQuery({
    queryKey: ["dash", "dashboard", id],
    queryFn: ({ signal }) => api.fetchDashboard(id as string, signal),
    enabled: Boolean(id),
  });

export const useSiteSummary = (projectId: string | undefined) =>
  useQuery({
    queryKey: ["dash", "site-summary", projectId],
    queryFn: ({ signal }) => api.fetchSiteSummary(projectId as string, signal),
    enabled: Boolean(projectId),
    staleTime: META_STALE,
    retry: false,
  });

export const useAlertCounts = (projectId: string | undefined, enabled = true) =>
  useQuery({
    queryKey: ["dash", "alert-counts", projectId],
    queryFn: ({ signal }) => api.fetchAlertCounts(projectId as string, signal),
    enabled: Boolean(projectId) && enabled,
    staleTime: 60_000,
    retry: false,
  });
