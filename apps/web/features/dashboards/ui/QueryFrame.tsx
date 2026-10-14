"use client";

import { useEffect, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import type { UseQueryResult } from "@tanstack/react-query";
import { WidgetFrame, type WidgetFrameProps } from "./WidgetFrame";

type Stamped = { asOf: string; provisionalShare: number };

export interface QueryFrameProps<T extends Stamped>
  extends Omit<WidgetFrameProps, "status" | "asOf" | "provisionalShare" | "children" | "onRetry" | "errorMessage" | "error"> {
  query: UseQueryResult<T>;
  isEmpty?: (data: T) => boolean;
  errorMessage?: string;
  /** Reports the provisional share of the loaded data to the page banner. */
  report?: (id: string, share: number | null) => void;
  children: (data: T) => ReactNode;
}

/** Binds a react-query result to a WidgetFrame: loading, error with retry, empty, and the timestamped footer. */
export function QueryFrame<T extends Stamped>({ query, isEmpty, report, children, errorMessage, ...frame }: QueryFrameProps<T>) {
  const t = useTranslations("common");
  const data = query.data;
  const empty = data ? Boolean(isEmpty?.(data)) : false;
  const share = data && !empty ? data.provisionalShare : null;
  useEffect(() => {
    report?.(frame.id, share);
    return () => report?.(frame.id, null);
  }, [report, frame.id, share]);

  const status = query.isPending ? "loading" : query.isError && !data ? "error" : empty ? "empty" : "ready";
  return (
    <WidgetFrame
      {...frame}
      status={status}
      asOf={data?.asOf}
      provisionalShare={data?.provisionalShare}
      errorMessage={errorMessage ?? t("error")}
      onRetry={() => void query.refetch()}
      error={query.error}
    >
      {data ? children(data) : null}
    </WidgetFrame>
  );
}
