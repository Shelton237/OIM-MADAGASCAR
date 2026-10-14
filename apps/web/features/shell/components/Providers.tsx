"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { queryRetryDelay, shouldRetryQuery, wireOnlineManager } from "../lib/network";
import { ToastProvider } from "../ui/Toast";

export function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 15_000,
        refetchOnWindowFocus: false,
        // Back online: stale queries refetch by themselves (onlineManager, see wireOnlineManager).
        refetchOnReconnect: true,
        // Authorisation and validation errors do not heal by retrying; 5xx, time limits and lost connections may.
        retry: shouldRetryQuery,
        retryDelay: queryRetryDelay,
      },
    },
  });
}

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(() => {
    wireOnlineManager();
    return makeQueryClient();
  });
  return (
    <QueryClientProvider client={client}>
      <ToastProvider>{children}</ToastProvider>
    </QueryClientProvider>
  );
}
